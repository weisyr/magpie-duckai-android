// magpie-duckai: upstream request construction
// chat body 形状 = bai666/HaizhuAI 双源实锤（规划 §4.4）。
// 挑战链 = duckai-cpa ChallengeManager（src/challenge.mjs 移植，MIT）。
// 传输层（2026-12-02 风控实锤）：
//   - /status、/models、quack token 刷新：宿主 fetch 即可（无 TLS 校验，全探针实锤）。
//   - /duckchat/v1/chat：校验 TLS/H2 指纹，Bun/Node fetch 一律 418 ERR_BN_LIMIT，
//     唯一稳定通道 = curl_cffi（chrome136）子进程传输（src/cffi-transport.mjs）。
//   - chat 头绝不带 x-fe-version：12 月新风控下该头是负判据（带任何值都 418）。
import { randomUUID } from "node:crypto"
import { ChallengeManager } from "./challenge.mjs"
import { cffiFetch, cffiFetchCompat } from "./cffi-transport.mjs"
import { CHAT_PATH, QUACK_TOKEN_URL, UA } from "./context.mjs"

// 挑战管理器单例（进程级；base URL 固定 duck.ai）
// 挑战获取走宿主 fetch（/status 无指纹校验）；chat 走 cffiFetch。
let challengeManager = null
export function getChallengeManager({ userAgent = UA, fetchImpl = cffiFetchCompat } = {}) {
  if (!challengeManager) {
    challengeManager = new ChallengeManager({
      baseUrl: "https://duck.ai",
      userAgent,
      fetchImpl,
      logger: { debug: () => {}, warn: () => {} },
    })
  }
  return challengeManager
}

export function buildChatBody({ history, model, reasoningEffort = "", webSearch = false }) {
  const body = {
    model: String(model ?? ""),
    messages: Array.isArray(history) ? history : [],
    canUseTools: false, // M2-P2 实验才开工具模拟
    canUseWebSearch: webSearch === true,
    canUseApproxLocation: null,
    canDelegateImageGeneration: null,
    canUploadFiles: false,
    replySuggestionsVersion: 1,
    canShowGreeting: false,
  }
  const effort = String(reasoningEffort ?? "").trim()
  if (effort) body.reasoningEffort = effort
  return body
}

export function chatUrl(chatBase) {
  return `${String(chatBase).replace(/\/+$/, "")}${CHAT_PATH}`
}

// 最终配方 chat 请求头：不带 x-fe-version（负判据），挑战头必带
export function buildChatHeaders({ authorization, userAgent, challengeHeader }) {
  return {
    "content-type": "application/json",
    accept: "text/event-stream",
    "accept-language": "en-US,en;q=0.9",
    "user-agent": userAgent,
    origin: "https://duck.ai",
    referer: "https://duck.ai/",
    "x-vqd-hash-1": challengeHeader,
    "x-duckai-response-id": randomUUID(),
    ...(authorization ? { authorization } : {}),
  }
}

// 挑战链 chat 请求：acquire 挑战 → 组头 → curl_cffi 子进程发请求 → commit 响应头滚动挑战
export async function openChatStream({
  history,
  model,
  reasoningEffort = "",
  webSearch = false,
  authorization,
  userAgent = UA,
  chatBase,
  signal,
  fetchImpl = cffiFetchCompat,
}) {
  const mgr = getChallengeManager({ userAgent, fetchImpl })
  const body = buildChatBody({ history, model, reasoningEffort, webSearch })

  // 418/429 是 duck.ai 的风控/限速窗口：挑战失效或 BN_LIMIT。
  // 直接透传给调用方只会让「这条消息发不出去」，而窗口通常只有几秒到一两分钟。
  // 这里自动重试一次：invalidate → 重新 /status 拿挑战 → 等一小段（尊重 retry-after，
  // 上限 8s）→ 重发。仍失败才返回，调用方看到的是最终结果。
  const sendOnce = async (lease) => {
    const headers = buildChatHeaders({ authorization, userAgent, challengeHeader: lease.header })
    const res = await cffiFetch({
      url: chatUrl(chatBase),
      headers,
      body: JSON.stringify(body),
      timeoutMs: 180_000,
    })
    lease.commit(res.headers)
    return res
  }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const abortError = () => Object.assign(new Error("chat 请求已中止"), { name: "AbortError" })

  let lease = await mgr.acquire({ reason: `chat:${model}` })
  try {
    let res
    try {
      if (signal?.aborted) throw abortError()
      res = await sendOnce(lease)
    } finally {
      lease.release()
    }
    if ((res.status === 418 || res.status === 429) && signal?.aborted !== true) {
      const waitMs = res.status === 429
        ? Math.min(8000, Math.max(1500, Number(res.headers.get("retry-after")) * 1000 || 3000))
        : 2000
      await mgr.invalidate(`chat:${res.status}`)
      await wait(waitMs)
      if (signal?.aborted) throw abortError()
      lease = await mgr.acquire({ reason: `chat-retry:${model}` })
      try {
        res = await sendOnce(lease)
      } finally {
        lease.release()
      }
      if (res.status === 418 || res.status === 429) {
        await mgr.invalidate(`chat:${res.status}`) // 让下一次请求重新 /status
      }
    }
    return res
  } catch (error) {
    throw error
  }
}

// 订阅 token 刷新：用保存的 refresh cookie 换新 access token（duckai-cpa SUBSCRIPTION-LOGIN.md 实锤）
// quack 端点无 TLS 指纹校验，宿主 fetch 即可。
export async function refreshSubscriptionToken(refreshCookie, { fetchImpl = fetch, signal } = {}) {
  if (!refreshCookie) throw new Error("没有保存 refresh cookie，无法续期订阅 token")
  const res = await fetchImpl(QUACK_TOKEN_URL, {
    method: "GET",
    headers: {
      accept: "application/json",
      "user-agent": UA,
      cookie: refreshCookie,
      referer: "https://duck.ai/",
    },
    signal,
  })
  if (res.status === 401) {
    throw Object.assign(new Error("refresh cookie 已失效，请重新获取订阅 token"), { signIn: "expired" })
  }
  if (!res.ok) throw new Error(`刷新订阅 token 失败：HTTP ${res.status}`)
  const json = await res.json().catch(() => null)
  const access = json?.access_token
  if (!access) throw new Error("刷新响应中没有 access_token")
  return { access, expires: Date.now() + (Number(json.expires_in) || 14400) * 1000 }
}
