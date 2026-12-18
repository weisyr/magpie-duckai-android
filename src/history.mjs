// magpie-duckai: message history → duck.ai wire format
// 参照 bai666 history.mjs 语义 + 规划 §4.6（19k 单条限 / 60k 预算 / system 折叠）。
// M1：纯文本（图片/文件标注省略）；M2 升级 vision 部件。

import { CONTEXT_BUDGET_CHARS, MAX_MESSAGE_CHARS } from "./context.mjs"

const IMAGE_OMITTED = "[图片已省略：本通道暂不转发图片]"
const FILE_OMITTED = "[附件已省略：本通道暂不转发文件]"
const TOOL_RESULT_PREFIX = "[工具结果]"

function partsText(parts) {
  const out = []
  for (const part of parts ?? []) {
    if (part == null) continue
    if (typeof part === "string") { out.push(part); continue }
    const type = String(part.type ?? "")
    if (type === "text" || type === "input_text" || type === "output_text") {
      out.push(String(part.text ?? ""))
      continue
    }
    if (type === "image_url" || type === "image" || type === "input_image") { out.push(IMAGE_OMITTED); continue }
    if (type === "file" || type === "input_file" || type === "attachment" || type === "document") {
      out.push(FILE_OMITTED); continue
    }
    if (typeof part.text === "string") out.push(part.text)
  }
  return out.join("\n").trim()
}

export function textOfContent(content) {
  if (content == null) return ""
  if (typeof content === "string") return content
  if (typeof content === "number" || typeof content === "boolean") return String(content)
  if (Array.isArray(content)) return partsText(content)
  if (typeof content === "object") {
    if (typeof content.text === "string") return content.text
    if (typeof content.content === "string") return content.content
    if (Array.isArray(content.content)) return partsText(content.content)
  }
  return ""
}

function normalizeRole(role) {
  const r = String(role ?? "user").toLowerCase()
  if (r === "assistant") return "assistant"
  if (r === "system" || r === "developer") return "system"
  return "user" // user / tool / function / 其他 → user
}

export function toParts(messages) {
  const parts = []
  for (const m of Array.isArray(messages) ? messages : []) {
    const originalRole = String(m?.role ?? "user").toLowerCase()
    const role = normalizeRole(m?.role)
    let text = textOfContent(m?.content)

    // tool_calls 摘要（assistant 发起的调用，M1 无工具也照录防信息丢失）
    const calls = Array.isArray(m?.tool_calls) ? m.tool_calls : []
    if (calls.length > 0) {
      const notes = calls.map(
        (c) => `[调用工具 ${c?.function?.name ?? c?.name ?? "tool"}：${String(c?.function?.arguments ?? "").slice(0, 300)}]`,
      )
      text = [text, ...notes].filter(Boolean).join("\n")
    }
    if (originalRole === "tool" || originalRole === "function") {
      text = `${TOOL_RESULT_PREFIX}\n${text}`
    }
    if (!text) continue
    parts.push({ role, text })
  }
  return parts
}

export function foldSystem(parts) {
  const sys = parts.filter((p) => p.role === "system" && p.text).map((p) => p.text)
  const rest = parts.filter((p) => p.role !== "system").map((p) => ({ ...p }))
  if (sys.length === 0) return rest
  const instructions = sys.join("\n\n")
  const i = rest.findIndex((p) => p.role === "user")
  if (i >= 0) {
    rest[i].text = `${instructions}\n\n${rest[i].text}`
    return rest
  }
  return [{ role: "user", text: instructions }, ...rest]
}

export function mergeAdjacent(parts) {
  const out = []
  for (const p of parts) {
    const prev = out[out.length - 1]
    if (prev && prev.role === p.role) {
      prev.text = `${prev.text}\n\n${p.text}`
      continue
    }
    out.push({ ...p })
  }
  return out
}

export function clipText(text, max) {
  const s = String(text ?? "")
  if (!Number.isFinite(max) || max <= 0) return ""
  if (s.length <= max) return s
  const marker = "\n…(中间省略)…\n"
  if (max <= marker.length + 8) return s.slice(0, max)
  const usable = max - marker.length
  const head = Math.max(1, Math.floor(usable * 0.55))
  const tail = Math.max(0, usable - head)
  return s.slice(0, head) + marker + (tail > 0 ? s.slice(-tail) : "")
}

export function trimParts(parts, { budget = CONTEXT_BUDGET_CHARS, maxMessage = MAX_MESSAGE_CHARS } = {}) {
  const clipped = parts.map((p) => ({ ...p, text: clipText(p.text, maxMessage) }))
  let total = clipped.reduce((sum, p) => sum + p.text.length, 0)
  if (total <= budget) return clipped
  // 从最新往回保留；丢掉的轮次在头部放省略说明
  const kept = []
  let used = 0
  for (let i = clipped.length - 1; i >= 0; i--) {
    const cost = clipped[i].text.length + 2
    if (used + cost > budget) break
    kept.unshift(clipped[i])
    used += cost
  }
  const omitted = clipped.length - kept.length
  if (omitted > 0 && kept.length > 0) {
    kept.unshift({ role: "user", text: `[早前的 ${omitted} 条消息因长度限制已省略]` })
  }
  return kept
}

export function toDuckMessages(parts) {
  return parts.map((p) => ({ role: p.role, content: [{ type: "text", text: p.text }] }))
}

export function buildHistory(messages, opts = {}) {
  const parts = trimParts(mergeAdjacent(foldSystem(toParts(messages))), opts)
  const history = toDuckMessages(parts)
  const characters = history.reduce(
    (sum, m) => sum + m.content.reduce((s, part) => s + part.text.length, 0),
    0,
  )
  return { history, characters }
}
