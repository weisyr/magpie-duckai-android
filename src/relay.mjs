// magpie-duckai: duck.ai SSE → OpenAI chat.completion.chunk relay
// 帧语义参照 bai666 relay.mjs（data 行 / 控制标记 / 错误帧 / 409 restart）。
// 与 bai666 的差异：M1 起就透传 reasoning（cobbdzon 先例），usage 按字符估算。

import { randomUUID } from "node:crypto"
import { ApiError } from "./errors.mjs"

const CONTROL_MARKER =
  /\[(?:PING|DONE|LIMIT_CONVERSATION(?::[^\]]*)?|CHAT_TITLE(?::[^\]]*)?|FIXED_COST_WINDOW_USAGE(?::[^\]]*)?|SUMMARY_REFRESH_HINT(?::[^\]]*)?)\]/g

const EMPTY_ANSWER_NOTE = "（Duck.ai 上游这次没有返回文本内容）"

export function stripMarkers(text) {
  return String(text ?? "").replace(CONTROL_MARKER, "").trim()
}

// SSE 文本 → 帧序列。duck.ai 的流两种行都有：`data: <帧>` 和裸帧行（bai666 frameOfLine 同语义）。
export async function* frames(source) {
  let buf = ""
  for await (const chunk of source ?? []) {
    buf += String(chunk ?? "")
    for (;;) {
      const nl = buf.search(/\r?\n/)
      if (nl < 0) break
      const line = buf.slice(0, nl)
      buf = buf.slice(nl + (buf[nl] === "\r" ? 2 : 1))
      const t = line.trim()
      if (!t) continue
      if (t.startsWith("data:")) yield t.slice(5).trim()
      else if (t.startsWith("event:") || t.startsWith("id:") || t.startsWith("retry:") || t.startsWith(":")) continue
      else yield t // 裸帧行
    }
  }
  const tail = buf.trim()
  if (tail) {
    if (tail.startsWith("data:")) yield tail.slice(5).trim()
    else if (!/^(?:event|id|retry):/.test(tail) && !tail.startsWith(":")) yield tail
  }
}

function frameText(body) {
  if (typeof body === "string") return body
  if (!body || typeof body !== "object") return ""
  for (const key of ["message", "content", "text", "delta"]) {
    const v = body[key]
    if (typeof v === "string") return v
    if (Array.isArray(v)) {
      const parts = v
        .filter((p) => typeof p === "string" || (p && String(p.type ?? "text").startsWith("text") && typeof p.text === "string"))
        .map((p) => (typeof p === "string" ? p : p.text))
      if (parts.length > 0) return parts.join("")
    }
    if (v && typeof v === "object") {
      const nested = typeof v.message === "string" ? v.message : typeof v.text === "string" ? v.text : null
      if (nested) return nested
    }
  }
  return ""
}

// 单帧分类：{kind: text|error|terminal|ignored, text?}
export function readFrame(raw) {
  const s = String(raw ?? "")
  if (!s.trim()) return { kind: "ignored" }
  if (/\[DONE\]/.test(s)) {
    const text = stripMarkers(s)
    return text ? { kind: "text", text, terminal: true } : { kind: "terminal" }
  }
  if (!s.startsWith("{")) {
    const text = stripMarkers(s)
    return text ? { kind: "text", text } : { kind: "ignored" }
  }
  let body
  try { body = JSON.parse(s) } catch { return { kind: "ignored" } }
  if (body?.action === "error" || (typeof body?.type === "string" && body.type.startsWith("ERR_"))) {
    return { kind: "error", payload: body }
  }
  // reasoning 帧（v2.6x 上游在 message 外另发 reasoning 字段/帧）
  const reasoning = typeof body?.reasoning === "string" ? body.reasoning : typeof body?.reasoning_content === "string" ? body.reasoning_content : ""
  const role = typeof body?.role === "string" ? body.role : ""
  if (role === "" || role === "assistant") {
    const text = stripMarkers(frameText(body))
    if (text) return { kind: "text", text, reasoning: reasoning || undefined }
    if (reasoning) return { kind: "reasoning", reasoning: stripMarkers(reasoning) }
  }
  return { kind: "ignored" }
}

function chunkJson({ id, model, created, delta = {}, finishReason = null, usage, emptyChoices = false }) {
  const obj = {
    id, object: "chat.completion.chunk", created, model,
    choices: emptyChoices ? [] : [{ index: 0, delta, finish_reason: finishReason }],
  }
  if (usage) obj.usage = usage
  return `data: ${JSON.stringify(obj)}\n\n`
}

export function estimateUsage(promptChars, completionChars) {
  const prompt = Math.max(1, Math.round(Number(promptChars || 0) / 4))
  const completion = Math.max(1, Math.round(Number(completionChars || 0) / 4))
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion }
}

// reader 文本流
export async function* textChunks(reader) {
  const decoder = new TextDecoder()
  if (!reader) return
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      const text = decoder.decode(value, { stream: true })
      if (text) yield text
    }
    const tail = decoder.decode()
    if (tail) yield tail
  } finally {
    try { reader.releaseLock() } catch { /* ignore */ }
  }
}

// 主转换：duck.ai SSE → OpenAI SSE 流（ReadableStream）
export function sseToOpenAI({ source, model, promptChars = 0, includeUsage = false, onCancel }) {
  const id = `chatcmpl-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`
  const created = Math.floor(Date.now() / 1000)
  const encoder = new TextEncoder()
  let sentRole = false
  let sentReasoning = false
  let completionChars = 0
  let closed = false
  let sawText = false

  return new ReadableStream({
    async start(controller) {
      const push = (data) => {
        if (closed) return
        try { controller.enqueue(encoder.encode(data)) } catch { closed = true }
      }
      const sendRole = () => {
        if (sentRole) return
        sentRole = true
        push(chunkJson({ id, model, created, delta: { role: "assistant", content: "" } }))
      }
      const sendReasoning = (text) => {
        if (!text || closed) return
        sendRole()
        sentReasoning = true
        push(chunkJson({ id, model, created, delta: { reasoning_content: text } }))
      }
      const sendText = (text) => {
        if (!text || closed) return
        sendRole()
        sawText = true
        completionChars += text.length
        push(chunkJson({ id, model, created, delta: { content: text } }))
      }

      try {
        for await (const frame of frames(source)) {
          if (closed) return
          const r = readFrame(frame)
          if (r.kind === "error") {
            const p = r.payload ?? {}
            throw new ApiError(
              `duck.ai 上游错误：${String(p.type || p.status || "unknown")}${p.message ? ` ${String(p.message).slice(0, 200)}` : ""}`,
              { status: 502, code: "upstream_error" },
            )
          }
          if (r.kind === "reasoning") sendReasoning(r.reasoning)
          if (r.kind === "text") {
            if (r.reasoning) sendReasoning(r.reasoning)
            sendText(r.text)
          }
          if (r.kind === "terminal") break
        }
        if (closed) return
        if (!sawText && !sentReasoning) sendText(EMPTY_ANSWER_NOTE)
        sendRole()
        push(chunkJson({ id, model, created, delta: {}, finishReason: "stop" }))
        if (includeUsage) {
          push(chunkJson({ id, model, created, emptyChoices: true, usage: estimateUsage(promptChars, completionChars) }))
        }
        push("data: [DONE]\n\n")
        controller.close()
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        push(`data: ${JSON.stringify({ error: { message, type: "api_error", code: error?.code || "upstream_error" } })}\n\n`)
        push("data: [DONE]\n\n")
        try { controller.close() } catch { /* ignore */ }
      } finally {
        if (typeof onCancel === "function") { try { onCancel() } catch { /* ignore */ } }
      }
    },
    cancel() {
      closed = true
      if (typeof onCancel === "function") { try { onCancel() } catch { /* ignore */ } }
    },
  })
}

// 非流式收集
export async function collectText(source) {
  let text = ""
  for await (const frame of frames(source)) {
    const r = readFrame(frame)
    if (r.kind === "error") {
      const p = r.payload ?? {}
      throw new ApiError(
        `duck.ai 上游错误：${String(p.type || p.status || "unknown")}${p.message ? ` ${String(p.message).slice(0, 200)}` : ""}`,
        { status: 502, code: "upstream_error" },
      )
    }
    if (r.kind === "text") text += (text ? "" : "") + r.text
    if (r.kind === "terminal") break
  }
  return text
}
