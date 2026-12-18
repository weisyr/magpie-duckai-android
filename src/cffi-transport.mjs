// magpie-duckai: curl_cffi 子进程传输层（2026-12-02 风控实锤的最终配方）
// duck.ai /duckchat/v1/chat 校验 TLS/H2 指纹：Bun/Node fetch 全部 418 ERR_BN_LIMIT，
// 唯一稳定通道 = Chrome 型指纹（python curl_cffi impersonate=chrome136）。
// 架构：插件进程（Bun）持有 ChallengeManager 求挑战；HTTP 字节流走本模块的持久
// python worker（bin/transport.py），stdin JSON 行进、stdout 元数据行 + 原始 SSE 字节流出。
// 关键不变量：stdout 是连续字节流，meta 行与响应体可能同 chunk 到达——必须保留
// leftover（教训：初版 readLine 丢同 chunk 余量，~50% 响应被静默吞掉）。
// maxConcurrency=1（package.json 已声明），worker 串行处理，不并发占用。
import { spawn, spawnSync } from "node:child_process"
import { chmodSync, existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import path from "node:path"

const TRANSPORT_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "transport.py")

// python 解释器探测顺序（Windows 先 python 再 py；类 unix 两者一致）
function pythonCandidates() {
  if (process.platform === "win32") return [["python"], ["py", "-3"], ["python3"]]
  return [["python3"], ["python"]]
}

let worker = null // { proc, channel } — 惰性创建，死亡后重建

// stdout 连续字节流的单消费者 channel：read() 返回当前全部缓冲（或 EOF null）。
// 同一时刻只有一个请求在读（串行队列），因此一个缓冲区就够。
function createChannel(stdout) {
  let buf = Buffer.alloc(0)
  let ended = false
  let error = null
  let pending = null // { resolve } — 最多一个等待者
  const flush = () => {
    if (!pending) return
    if (buf.length > 0 || ended || error) {
      const resolve = pending.resolve
      pending = null
      resolve()
    }
  }
  stdout.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk])
    flush()
  })
  stdout.on("end", () => {
    ended = true
    flush()
  })
  stdout.on("error", (err) => {
    error = err
    flush()
  })
  return {
    // 返回 {bytes: Buffer|null}：null = EOF/错误终止
    async read() {
      if (buf.length === 0 && !ended && !error) {
        await new Promise((resolve) => {
          pending = { resolve }
        })
      }
      if (buf.length > 0) {
        const out = buf
        buf = Buffer.alloc(0)
        return { bytes: out }
      }
      return null // EOF 或 error
    },
    get failure() {
      return error
    },
  }
}

// 优先用随包自带的 Go 传输器：Android(bionic) 上没有 curl_cffi 轮子，python 那条路装不起来。
// 协议与 bin/transport.py 完全一致，找不到再退回 python 探测。
// 这个二进制能不能在本进程的环境里跑起来（ENOEXEC = 架构不对，比如在桌面上
// 拿到的是 android 那份）。跑不起来的就跳过，别让它挡住 python 兜底。
function runnable(f) {
  try {
    const r = spawnSync(f, [], { input: "", timeout: 4000, stdio: ["pipe", "ignore", "ignore"] })
    if (r.error) {
      // ENOEXEC = 架构不对/内核不认；EACCES = 没执行位。这两种才跳过。
      const skip = r.error.code === "ENOEXEC" || r.error.code === "EACCES"
      console.warn(`[duckai] 传输器 ${path.basename(f)} 探测失败 code=${r.error.code} → ${skip ? "跳过" : "仍尝试"}`)
      return !skip
    }
    return true
  } catch (e) {
    console.warn(`[duckai] 传输器探测异常: ${e.message}`)
    return false
  }
}

function goTransportPath() {
  // 允许用 DUCKAI_TRANSPORT 指定（应急；App 环境里平台名可能不是 linux/darwin/win32）
  const envPath = process.env.DUCKAI_TRANSPORT
  if (envPath && existsSync(envPath) && runnable(envPath)) return envPath
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin")
  const names = [
    `duckai-transport-${process.platform}-${process.arch}`,
    "duckai-transport-android-arm64",
    "duckai-transport-android",
    "duckai-transport",
  ]
  for (const n of names) {
    const f = path.join(dir, n)
    if (existsSync(f) && runnable(f)) return f
  }
  return null
}

function spawnWorker() {
  let lastError = null
  try {
    const goBin = goTransportPath()
    if (!goBin) console.warn("[duckai] 未找到可用的 Go 传输器，回退 python（bin/ 下应有 duckai-transport-*）")
    if (goBin) {
      console.warn("[duckai] 使用 Go 传输器:", goBin)
      // 插件目录拷贝后可能丢执行位，先补上
      try { chmodSync(goBin, 0o755) } catch { /* 只读 FS 忽略 */ }
      const proc = spawn(goBin, [], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
      if (proc.pid) {
        proc.on("error", () => { if (worker?.proc === proc) worker = null })
        proc.stderr.resume()
        return { proc, channel: createChannel(proc.stdout) }
      }
    }
  } catch (error) {
    lastError = error
  }
  for (const argv of pythonCandidates()) {
    try {
      const proc = spawn(argv[0], [...argv.slice(1), "-u", TRANSPORT_SCRIPT], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      })
      proc.on("error", () => {
        if (worker?.proc === proc) worker = null
      })
      proc.stderr.resume() // 丢弃诊断输出，避免塞满管道
      const channel = createChannel(proc.stdout)
      return { proc, channel }
    } catch (error) {
      lastError = error
    }
  }
  throw new Error(
    `找不到可用的 python 解释器（试过：${pythonCandidates().map((a) => a.join(" ")).join("、")}）。` +
      `duck.ai 传输层需要 python3 + curl_cffi（pip install curl_cffi）。${lastError ? `最后错误：${lastError.message}` : ""}`,
  )
}

function getWorker() {
  if (!worker || worker.proc.exitCode !== null || worker.proc.killed) {
    worker = spawnWorker()
  }
  return worker
}

// 读到第一个换行为止；返回 { line, leftover }——leftover 是同 chunk 余量，必须续用
async function readMetaLine(channel) {
  let buf = Buffer.alloc(0)
  for (;;) {
    const nl = buf.indexOf("\n")
    if (nl >= 0) {
      return { line: buf.subarray(0, nl).toString("utf8"), leftover: buf.subarray(nl + 1) }
    }
    const got = await channel.read()
    if (!got) {
      throw new Error(
        `curl_cffi 传输进程意外退出（检查 python + curl_cffi 是否安装：pip install curl_cffi）${channel.failure ? `：${channel.failure.message}` : ""}`,
      )
    }
    buf = Buffer.concat([buf, got.bytes])
  }
}

// 用 worker 串行执行一次 POST，返回 Response 兼容对象。
// .headers 是真实 Headers（含滚动挑战，lease.commit 需要）；
// .body 是 ReadableStream（字节流读到 __END_<id>__ 标记为止）。
async function cffiPost(workerState, { url, headers, body, method = "POST", timeoutMs, impersonate, proxy }) {
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  const requestLine =
    JSON.stringify({ id, url, headers, body, method, timeout: Math.ceil((timeoutMs || 180_000) / 1000), impersonate, proxy }) + "\n"

  await new Promise((resolve, reject) => {
    workerState.proc.stdin.write(requestLine, (err) => (err ? reject(err) : resolve()))
  })

  const { line: metaLine, leftover: streamBuf } = await readMetaLine(workerState.channel)
  let meta
  try {
    meta = JSON.parse(metaLine)
  } catch {
    throw new Error(`curl_cffi 传输层元数据行异常：${metaLine.slice(0, 200)}`)
  }
  if (meta.error) throw new Error(`curl_cffi 传输失败：${meta.error}`)

  let leftover = Buffer.from(streamBuf) // 可写副本（subarray 共享底层，复制隔离）
  const endMarker = Buffer.from(`\n__END_${meta.id ?? id}__\n`)

  // pull 模式：从 leftover/channel 逐段喂下游；END 标记前最多扣留 marker.length-1 字节防跨 chunk 撕裂
  const byteStream = new ReadableStream({
    async pull(controller) {
      for (;;) {
        const idx = leftover.indexOf(endMarker)
        if (idx >= 0) {
          if (idx > 0) controller.enqueue(new Uint8Array(leftover.subarray(0, idx)))
          leftover = Buffer.alloc(0)
          controller.close()
          return
        }
        const hold = Math.max(0, leftover.length - (endMarker.length - 1))
        if (hold > 0) {
          controller.enqueue(new Uint8Array(leftover.subarray(0, hold)))
          leftover = leftover.subarray(hold)
        }
        const got = await workerState.channel.read()
        if (!got) {
          // worker 退出且无标记：把余量吐给下游后关闭（不吞错——上游可能确实断流）
          if (leftover.length > 0) {
            controller.enqueue(new Uint8Array(leftover))
            leftover = Buffer.alloc(0)
          }
          controller.close()
          return
        }
        leftover = Buffer.concat([leftover, got.bytes])
      }
    },
  })

  return {
    ok: meta.status >= 200 && meta.status < 300,
    status: meta.status,
    headers: new Headers(meta.headers || {}),
    text: async () => {
      const reader = byteStream.getReader()
      const chunks = []
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        chunks.push(value)
      }
      return Buffer.concat(chunks).toString("utf8")
    },
    body: byteStream,
  }
}

// 传输层主入口：串行 + 单飞。返回 Response 兼容对象（.ok/.status/.headers/.text/.body）。
let _queue = Promise.resolve()
function serialized(fn) {
  const run = _queue.then(fn, fn)
  _queue = run.then(() => undefined, () => undefined)
  return run
}

export async function cffiFetch({ url, headers, body, method = "POST", timeoutMs = 180_000, impersonate = "chrome136", proxy }) {
  return serialized(async () => {
    const res = await cffiPost(getWorker(), { url, headers, body, method, timeoutMs, impersonate, proxy })
    let text = ""
    try { text = await res.text() } catch { text = "" }
    const bytes = new TextEncoder().encode(text)
    return {
      ok: res.ok, status: res.status, headers: res.headers,
      text: async () => text,
      body: new ReadableStream({ start(c) { c.enqueue(bytes); c.close() } }),
    }
  })
}

export async function cffiFetchCompat(input, init = {}) {
  let url, headers = {}, body = "", method
  if (typeof input !== "string") {
    url = String(input.url); method = input.method
    try {
      if (input.headers && typeof input.headers.forEach === "function") input.headers.forEach((v, k) => { headers[k] = String(v) })
      else if (input.headers && typeof input.headers === "object") for (const [k, v] of Object.entries(input.headers)) if (v != null) headers[k] = String(v)
    } catch {}
  } else url = input
  if (init.headers) {
    if (Array.isArray(init.headers)) for (const [k, v] of init.headers) headers[String(k)] = String(v)
    else if (typeof Headers !== "undefined" && init.headers instanceof Headers) init.headers.forEach((v, k) => { headers[k] = String(v) })
    else if (init.headers instanceof Object) for (const [k, v] of Object.entries(init.headers)) if (v != null) headers[k] = String(v)
  }
  method = String(init.method || method || (init.body != null ? "POST" : "GET")).toUpperCase()
  if (method !== "GET" && method !== "HEAD") {
    if (init.body != null) body = String(init.body)
    else if (input && typeof input !== "string" && input.body) { try { body = String(await input.text()) } catch { body = "" } }
  }
  const timeoutMs = init.timeout ? Number(init.timeout) * 1000 : (init.timeoutMs ? Number(init.timeoutMs) : 30_000)
  return cffiFetch({ url, headers, body, method, timeoutMs, proxy: init.proxy })
}

export function installGlobalFetch() {
  if (globalThis.fetch !== cffiFetchCompat) globalThis.fetch = cffiFetchCompat
}

// 供探针/测试清理
export function closeTransport() {
  if (worker) {
    try { worker.proc.stdin.end() } catch { /* ignore */ }
    try { worker.proc.kill() } catch { /* ignore */ }
    worker = null
  }
}

export const TRANSPORT_ARCH = "curl_cffi-subprocess"
