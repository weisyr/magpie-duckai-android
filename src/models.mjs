// magpie-duckai: model catalog
// 静态 fallback 表（与 tests/fixtures/models-catalog.json 实测目录对齐，2026-12-02）
// + 动态目录采纳（GET /duckchat/v1/models，entityHasAccess 过滤）。
import {
  MAX_MESSAGE_CHARS,
  OUTPUT_TOKENS,
  PROVIDER,
  TAG_FREE,
  TAG_PAID,
} from "./context.mjs"

// 免费匿名 6 模型（entityHasAccess=true @ anonymous）
const FREE_MODELS = [
  { id: "gpt-6-luna", name: "GPT-6 Luna", reasoning: true, efforts: ["none", "low"], vision: true, webSearch: true },
  { id: "gpt-5.4-mini", name: "GPT-5.4 mini", reasoning: true, efforts: ["none", "low", "medium"], vision: true, webSearch: true },
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", reasoning: true, efforts: ["none", "low"], vision: true, webSearch: true },
  { id: "mistral-small-2603", name: "Mistral Small 4", reasoning: false, efforts: [], vision: false, webSearch: false },
  { id: "tinfoil/gpt-oss-120b", name: "gpt-oss 120B", reasoning: true, efforts: ["low"], vision: false, webSearch: false },
  { id: "tinfoil/gemma4-31b", name: "Gemma 4 31B", reasoning: true, efforts: ["none", "low"], vision: true, webSearch: true },
]

// 订阅模型（accessTier 不含 free；匿名请求上游回 404）
const PAID_MODELS = [
  { id: "gpt-5.6-terra", name: "GPT-5.6 Terra", tier: "plus", reasoning: true, efforts: ["none", "low", "medium"], vision: true, webSearch: true },
  { id: "gpt-5.6-sol", name: "GPT-5.6 Sol", tier: "pro", reasoning: true, efforts: ["none", "low", "medium"], vision: true, webSearch: true },
  { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", tier: "plus", reasoning: true, efforts: ["none", "low", "medium"], vision: true, webSearch: true },
  { id: "claude-opus-5-5", name: "Claude Opus 5.5", tier: "pro", reasoning: true, efforts: ["none", "low", "medium"], vision: true, webSearch: true },
]

// duck.ai 按字符数限制而非 token；上下文窗口按 chars/3 保守换算给 magpie 展示
const CHARS_PER_TOKEN = 3

function magpieModel(def, { free }) {
  const tags = [free ? TAG_FREE : TAG_PAID]
  if (def.vision) tags.push("能看图")
  return {
    id: def.id,
    name: def.name,
    limit: {
      context: CONTEXT_WINDOW_TOKENS, // 展示用（与 devtools 的 30000 对齐）
      output: OUTPUT_TOKENS,
    },
    reasoning: def.reasoning,
    // 未知档位一律不发 reasoningEffort，避免上游 400
    tool_call: false, // M1 不做工具模拟；P2 实验再开
    attachment: def.vision,
    ...(free ? { free: true } : {}),
    tag: tags.join(" · "),
    // duckai 原生档位，供请求构造时 clamp
    _efforts: def.efforts,
    _vision: def.vision,
    _webSearch: def.webSearch,
  }
}

export function staticTable({ subscribed = false } = {}) {
  const table = {}
  for (const def of FREE_MODELS) table[def.id] = magpieModel(def, { free: true })
  if (subscribed) {
    for (const def of PAID_MODELS) table[def.id] = magpieModel(def, { free: false })
  }
  return table
}

export function paidModelIds() {
  return PAID_MODELS.map((m) => m.id)
}

// 订阅档位（JWT entitlements name 字段）→ 可用付费模型 id 列表
export function paidModelsForEntitlement(entitlement) {
  const tier = String(entitlement || "").toLowerCase()
  if (tier !== "plus" && tier !== "pro") return []
  if (tier === "pro") return PAID_MODELS.map((m) => m.id)
  return PAID_MODELS.filter((m) => m.tier === "plus").map((m) => m.id)
}

// ---- 动态目录（live catalogue）----

let liveCatalog = null // { at: number, models: [{id,name,efforts,vision,webSearch,free}] }

export function adoptCatalog(payload, { now = Date.now() } = {}) {
  const list = Array.isArray(payload?.models) ? payload.models : []
  const models = []
  for (const entry of list) {
    const id = String(entry?.id ?? "").trim()
    if (!id) continue
    const free = entry.entityHasAccess === true && (entry.accessTier ?? []).includes("free")
    const efforts = (entry.supportedReasoningEffort ?? []).map(String)
    models.push({
      id,
      name: String(entry.name ?? id),
      free,
      efforts,
      vision: entry.supportsImageUpload === true,
      webSearch: (entry.supportedTools ?? []).includes("WebSearch"),
    })
  }
  if (models.length === 0) return false
  liveCatalog = { at: now, models }
  return true
}

export function catalogueStale(now = Date.now()) {
  if (!liveCatalog) return true
  return now - liveCatalog.at >= 600_000
}

// 合成 magpie 模型表：live 优先，静态 fallback
// paidIds：该账号可用的付费模型 id 集合（由 auth.entitlementsToPaidIds 从 JWT entitlements 算出）
export function modelTable({ paidIds = [] } = {}) {
  const allowed = new Set(paidIds)
  const table = {}

  const source = liveCatalog?.models
  if (source && source.length > 0) {
    for (const def of source) {
      if (!def.free && !allowed.has(def.id)) continue // 无订阅不列付费模型
      table[def.id] = magpieModel(def, { free: def.free })
    }
  } else {
    Object.assign(table, staticTable({ subscribed: allowed.size > 0 }))
  }

  // live 目录缺付费模型时的补位（订阅用户保证可见）
  if (allowed.size > 0 && liveCatalog) {
    for (const def of PAID_MODELS) {
      if (allowed.has(def.id) && !table[def.id]) table[def.id] = magpieModel(def, { free: false })
    }
  }
  return table
}

export function resolveModel(rawModel, paidIds = []) {
  const table = modelTable({ paidIds })
  const id = String(rawModel ?? "").trim()
  if (table[id]) return table[id]
  // 容错：剥供应商前缀（duckduckai/xxx、duckai/xxx）
  const bare = id.replace(/^(?:duckduckai|duckai|duck\.ai)\//i, "")
  return table[bare] ?? null
}

export function grantedEfforts(modelDef) {
  return Array.isArray(modelDef?._efforts) ? modelDef._efforts : []
}

export function allModelIds(paidIds = []) {
  return Object.keys(modelTable({ paidIds }))
}

// duck.ai 实际可用上下文（devtools 面板显示 30000 token）。原来按单条字符硬限
// 除 3 算成 6333，下游 DSH 的压缩策略就容易算不出 budget。
export const CONTEXT_WINDOW_TOKENS = 30_000

export function contextTokensFor(model) {
  return CONTEXT_WINDOW_TOKENS
}

export const _internal = { FREE_MODELS, PAID_MODELS, CHARS_PER_TOKEN, magpieModel }
