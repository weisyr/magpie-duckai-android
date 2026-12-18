// magpie-duckai: upstream error classification & OpenAI error responses
// 错误码语义参照 bai666 ERROR-CODES + duckai-cpa PROTOCOL-ERRORS，映射决策见规划 §4.5。

export const CODES = {
  invalidRequest: "invalid_request",
  modelNotFound: "model_not_found",
  rateLimited: "rate_limited",
  upstreamUnavailable: "upstream_unavailable",
  upstreamTimeout: "upstream_timeout",
  upstreamError: "upstream_error",
  trustRequired: "trust_required", // 418 ERR_CHALLENGE：信任窗口失效，需浏览器解验证
  clientRejected: "client_rejected", // 418 ERR_BN_LIMIT：客户端形状被拒（UA/节点）
  countryNotSupported: "country_not_supported", // 451
  subscriptionRequired: "subscription_required", // 匿名请求付费模型（映射为 404 保留上游话术）
  notImplemented: "not_implemented",
  internalError: "internal_error",
}

export class ApiError extends Error {
  constructor(message, { status = 0, code = "", retryHintMs = 0, keepSignIn = false, signIn } = {}) {
    super(message)
    this.name = "ApiError"
    this.status = status
    this.code = code
    this.retryHintMs = retryHintMs
    this.keepSignIn = keepSignIn
    this.signIn = signIn
  }
}

function errTypeOf(status) {
  if (status === 400 || status === 404 || status === 422) return "invalid_request_error"
  if (status === 401 || status === 403) return "authentication_error"
  if (status === 429) return "rate_limit_error"
  if (status >= 500 || status === 0) return "api_error"
  return "api_error"
}

export function errorResponse(status, code, message, extraHeaders = {}) {
  const s = Number(status) >= 200 ? Number(status) : 502
  const out = { "content-type": "application/json; charset=utf-8", ...extraHeaders }
  return new Response(
    JSON.stringify({ error: { message, type: errTypeOf(s), code: code || "", status: s } }),
    { status: s, headers: out },
  )
}

export function asApiError(error) {
  if (error instanceof ApiError) return error
  if (error?.name === "AbortError" || error?.name === "TimeoutError") {
    return new ApiError(`等待 Duck.ai 上游超时：${error?.message ?? ""}`.trim(), {
      status: 504, code: CODES.upstreamTimeout,
    })
  }
  const cause = error?.cause?.code || error?.code || error?.message || "network error"
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy
  const hint = proxy
    ? `（已使用代理 ${proxy}，请确认它可用）`
    : "（当前无代理：duck.ai 在部分网络需要代理，请在 magpie 供应商设置里配置代理）"
  return new ApiError(`连不上 Duck.ai 上游：${String(cause)}${hint}`, { status: 503, code: CODES.upstreamUnavailable })
}

// 解析上游错误体：{"action":"error","status":418,"type":"ERR_...","overrideCode":".."}
export function parseUpstreamBody(text) {
  const raw = String(text ?? "").trim()
  if (!raw) return { status: 0, type: "", json: null, raw: "" }
  try {
    const json = JSON.parse(raw)
    if (json && typeof json === "object") {
      const status = Number(json.status) || 0
      const type = typeof json.type === "string" ? json.type : typeof json.code === "string" ? json.code : ""
      return { status, type, json, raw }
    }
  } catch { /* fallthrough */ }
  // SSE 帧里夹带的错误帧
  const m = raw.match(/"type"\s*:\s*"(ERR_[A-Z_]+)"/) || raw.match(/"(ERR_[A-Z_]+)"/)
  const statusM = raw.match(/"status"\s*:\s*(\d+)/)
  return { status: statusM ? Number(statusM[1]) : 0, type: m ? m[1] : "", json: null, raw }
}

// 上游错误分类 → 插件错误（规划 §4.5 映射表）
export function classifyUpstream(status, text, { model = "" } = {}) {
  const { type } = parseUpstreamBody(text)
  const s = Number(status) || 0
  const detail = String(text || "").replace(/\s+/g, " ").slice(0, 300)

  if (s === 451 || type === "ERR_COUNTRY_NOT_SUPPORTED") {
    return new ApiError(
      "duck.ai 对当前出口地区不可用（451）。请在 magpie 给 duckduckai 供应商或账号配置可用的代理节点。",
      { status: 503, code: CODES.countryNotSupported, retryHintMs: 0 },
    )
  }
  if (s === 418 && type === "ERR_CHALLENGE") {
    return new ApiError(
      `duck.ai 要求人机验证（信任窗口已失效）。请打开 duck.ai 聊天页解一次验证（同出口 IP），或点击账号卡片上的「打开 Duck.ai 解锁」按钮。${detail}`,
      { status: 503, code: CODES.trustRequired, retryHintMs: 0 },
    )
  }
  if (s === 418) { // ERR_BN_LIMIT：客户端形状被拒
    return new ApiError(
      `duck.ai 拒绝了客户端形状（ERR_BN_LIMIT）。通常是出口节点被风控——换一个代理节点后重试。${detail}`,
      { status: 503, code: CODES.clientRejected, retryHintMs: 1_800_000 },
    )
  }
  if (s === 429 || type === "ERR_RATE_LIMIT" || type === "ERR_USER_LIMIT") {
    return new ApiError(
      `duck.ai 限流（${type || s}）：匿名身份配额按出口 IP 与指纹计算，稍后自动恢复；多账号+不同代理可分散配额。${detail}`,
      { status: 429, code: CODES.rateLimited, retryHintMs: 60_000 },
    )
  }
  if (s === 404) {
    // 付费模型匿名请求 → 404，保留上游语义，让 magpie 换模型而不是标记登录失效
    const msg = type === "ERR_MODEL_RESTRICTED" || /subscript|restrict/i.test(text)
      ? `模型 ${model} 需要 Duck.ai 订阅（Plus/Pro）。可在 duckduckai 供应商用「Duck 订阅 Token」方式登录后使用。`
      : `duck.ai 没有或不再提供模型 ${model}。${detail}`
    return new ApiError(msg, { status: 404, code: CODES.modelNotFound })
  }
  if (s === 401 || s === 403) {
    // 订阅 token 失效（仅订阅账号会带 Authorization）
    return new ApiError(
      `duck.ai 拒绝了凭据（${s}）：订阅 token 可能已过期（有效期 4 小时），请重新获取或等待自动续期。${detail}`,
      { status: 401, code: CODES.upstreamError, signIn: "expired" },
    )
  }
  if (s === 409) {
    // continuation-restart-required 等
    return new ApiError(`duck.ai 要求重新发起请求（409 ${type || ""}），请重试。${detail}`, {
      status: 502, code: CODES.upstreamError,
    })
  }
  if (s >= 500) {
    return new ApiError(`duck.ai 服务端错误（${s}）：${detail || "无详情"}`, { status: 502, code: CODES.upstreamError })
  }
  return new ApiError(`duck.ai 返回 ${s}：${detail || type || "未知错误"}`, { status: 502, code: CODES.upstreamError })
}

export { errorTypeOf_ as _errTypeOf }
function errorTypeOf_() {}
