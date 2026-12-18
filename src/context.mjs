// magpie-duckai: shared constants
// Provider id "duckduckai"（避让 baijiu666/magpie-DuckAI 的 "duckai"，两插件同装时后装者生效）。

export const PROVIDER = "duckduckai"
export const PROVIDER_NAME = "Duck.ai"

export const API_BASE = "https://duckduckgo.com"
export const CHAT_BASE = "https://duck.ai"
export const MODELS_PATH = "/duckchat/v1/models"
export const CHAT_PATH = "/duckchat/v1/chat"
export const STATUS_PATH = "/duckchat/v1/status"

// 匿名直通（信任窗口）最小请求头集合 —— bai666 实证四头即可
export const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36"

export const SDK = "@ai-sdk/openai-compatible"

export const CHAT_TIMEOUT_MS = 180_000
export const CATALOGUE_TIMEOUT_MS = 5_000
export const CATALOGUE_STALE_MS = 600_000

// duck.ai 上游硬限制（duckai-cpa 2026-11-01 实测：19,500 过 / 19,600 拒，按字符计）
export const MAX_MESSAGE_CHARS = 19_000
export const CONTEXT_BUDGET_CHARS = 60_000
export const OUTPUT_TOKENS = 4_096 // 估算值（上游无客户端常量）

// 订阅刷新端点（duckai-cpa SUBSCRIPTION-LOGIN.md 实锤）
export const QUACK_TOKEN_URL =
  "https://quack.duckduckgo.com/api/auth/v2/token?grant_type=refresh_token&client_id=fb417741-decf-4b1d-a614-32898aa8ecca"

// 匿名账号（免登录启用）
export const ANON_ACCESS = "anonymous"
export const ANON_LABEL = "Duck.ai 匿名通道"

// 信任窗口指引
export const DUCKAI_CHAT_URL = "https://duck.ai/chat"

// 付费模型需要订阅（accessTier 不含 free 的模型）
// 免费模型 tag 展示用
export const TAG_FREE = "匿名可用"
export const TAG_PAID = "需订阅"
export const TAG_VISION = "能看图"
