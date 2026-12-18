// magpie-duckai: auth helpers (JWT decode, entitlements)
import { paidModelsForEntitlement } from "./models.mjs"

// 解码 JWT payload（不验签——上游 API 才是验证者，这里只提取元数据）
export function decodeJwtPayload(token) {
  const parts = String(token ?? "").trim().split(".")
  if (parts.length < 2) return null
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/")
    const json = Buffer.from(b64, "base64").toString("utf-8")
    const payload = JSON.parse(json)
    return payload && typeof payload === "object" ? payload : null
  } catch {
    return null
  }
}

// 从订阅 access token 提取账号元数据
// duckai-cpa auth.js 实锤字段：api / email / exp / entitlements[{product:"Duck.ai", name:"plus"|"pro"}]
export function subscriptionMeta(token) {
  const payload = decodeJwtPayload(token)
  if (!payload) return null
  const entitlements = Array.isArray(payload.entitlements)
    ? payload.entitlements
        .filter((e) => e && String(e.product ?? "").toLowerCase() === "duck.ai")
        .map((e) => String(e.name ?? "").toLowerCase())
        .filter((n) => n === "plus" || n === "pro")
    : []
  const email = typeof payload.email === "string" ? payload.email : ""
  const exp = Number(payload.exp) || 0
  return {
    email,
    exp,
    expires: exp ? exp * 1000 : 0,
    entitlements,
    accountId: email || "duck-sub",
  }
}

// 订阅 token 是否有效（未过期且至少有一个 duck.ai entitlement）
export function subscriptionValid(meta, now = Date.now()) {
  if (!meta) return false
  if (meta.expires && meta.expires < now) return false
  return meta.entitlements.length > 0
}

// 订阅账号可用的模型 entitlement 集合
export function entitlementsToPaidIds(meta) {
  if (!meta) return []
  return meta.entitlements.flatMap(paidModelsForEntitlement)
}
