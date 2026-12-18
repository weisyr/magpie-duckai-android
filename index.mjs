// magpie-duckai: magpie provider plugin for duck.ai
// 设计与决策依据：D:\DS Harness\magpie-duckai-插件制作规划.md
// 路线：直连 duck.ai（信任窗口方案，匿名四头直通）；订阅 token 解锁付费模型。
import { randomUUID } from "node:crypto"

import {
  ANON_ACCESS,
  ANON_LABEL,
  CHAT_BASE,
  CHAT_TIMEOUT_MS,
  CATALOGUE_TIMEOUT_MS,
  CATALOGUE_STALE_MS,
  DUCKAI_CHAT_URL,
  MODELS_PATH,
  PROVIDER,
  PROVIDER_NAME,
  SDK,
  STATUS_PATH,
  UA,
} from "./src/context.mjs"
import { CODES, asApiError, classifyUpstream, errorResponse } from "./src/errors.mjs"
import {
  adoptCatalog,
  allModelIds,
  catalogueStale,
  grantedEfforts,
  modelTable,
  resolveModel,
  staticTable,
} from "./src/models.mjs"
import { entitlementsToPaidIds, subscriptionMeta, subscriptionValid } from "./src/auth.mjs"
import { buildHistory } from "./src/history.mjs"
import { chatUrl, openChatStream, refreshSubscriptionToken } from "./src/upstream.mjs"
import { installGlobalFetch } from "./src/cffi-transport.mjs"
import { collectText, sseToOpenAI, textChunks } from "./src/relay.mjs"

const NO_EXPIRY = 0

function urlOf(input) {
  if (typeof input === "string") return input
  if (input instanceof URL) return input.href
  if (input?.url) return String(input.url)
  return ""
}

async function bodyTextOf(input, init) {
  const body = init?.body
  if (typeof body === "string") return body
  if (body instanceof Uint8Array) return new TextDecoder().decode(body)
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(body))
  if (body && typeof body.getReader === "function") return await new Response(body).text()
  if (body && typeof body.text === "function") return await body.text()
  if (input instanceof Request) return await input.text()
  return ""
}

function isFiniteNumber(v) {
  return typeof v === "number" && Number.isFinite(v)
}

// anonymous 账号的 auth 对象 → null；订阅账号 → meta
function authMetaOf(auth) {
  if (!auth || auth.type !== "oauth") return null
  const access = String(auth.access ?? "")
  if (!access || access === ANON_ACCESS) return null
  return subscriptionMeta(access)
}

function reasoningEffortFor(modelDef) {
  const granted = grantedEfforts(modelDef)
  if (granted.length === 0) return ""
  if (granted.includes("none")) return "none"
  return granted[0]
}

// 固定窗口 id → 秒（usage windows span）
const WINDOW_SPAN = { six_hours: 6 * 3600, day: 86400, iso_week: 7 * 86400, month: 30 * 86400 }

export const DuckDuckAiPlugin = async (_input = {}, options = {}) => {
  installGlobalFetch()
  const fetchImpl = typeof options?.fetch === "function" ? options.fetch : fetch
  const chatBase = String(options?.chatBase || CHAT_BASE).replace(/\/+$/, "")
  const userAgent = typeof options?.userAgent === "string" && options.userAgent.trim() ? options.userAgent.trim() : UA

  let catalogInFlight = null

  const refreshCatalog = () => {
    const job = (async () => {
      try {
        const res = await fetchImpl(`${chatBase}${MODELS_PATH}`, {
          headers: {
            accept: "application/json",
            "user-agent": userAgent,
            referer: "https://duck.ai/",
            origin: "https://duck.ai",
            "x-vqd-accept": "1",
            "x-vqd-hash-1": "initial",
            "sec-fetch-mode": "cors",
          },
          signal: AbortSignal.timeout(CATALOGUE_TIMEOUT_MS),
        })
        if (res.ok) await adoptCatalog(res.json())
        return true
      } catch {
        return false
      } finally {
        catalogInFlight = null
      }
    })()
    catalogInFlight = job
    return job
  }

  const loadCatalog = async () => {
    if (!catalogueStale()) return
    await Promise.race([catalogInFlight ?? refreshCatalog(), new Promise((r) => setTimeout(r, CATALOGUE_TIMEOUT_MS + 500))])
  }

  // ---- 订阅账号辅助 ----

  const authOf = async (getAuth) => {
    const auth = await getAuth()
    if (!auth || auth.type !== "oauth") return { auth: null, meta: null, authorization: undefined }
    const access = String(auth.access ?? "")
    if (!access || access === ANON_ACCESS) return { auth, meta: null, authorization: undefined }
    return { auth, meta: subscriptionMeta(access), authorization: `Bearer ${access}` }
  }

  // chat 请求主路（loader.fetch 内部实现）
  const relayChat = async ({ body, signal, authorization, entitlements }) => {
    const wantsStream = body?.stream !== false
    const includeUsage = body?.stream_options?.include_usage === true
    const rawModel = body?.model
    const modelDef = resolveModel(rawModel, entitlements)
    if (!modelDef) {
      return errorResponse(
        404,
        CODES.modelNotFound,
        `Duck.ai 没有这个模型：${String(rawModel ?? "(空)")}。可用：${allModelIds(entitlements).join("、")}`,
      )
    }

    const webSearch = body?.web_search === true || body?.tools?.some?.((t) => t?.type === "web_search" || t?.function?.name === "web_search") === true
    const { history, characters } = buildHistory(body?.messages)
    if (history.length === 0) {
      return errorResponse(400, CODES.invalidRequest, "请求里没有任何可发送的内容（messages 全为空）")
    }

    let upstream
    try {
      upstream = await openChatStream({
        history,
        model: modelDef.id,
        reasoningEffort: reasoningEffortFor(modelDef),
        webSearch,
        authorization,
        userAgent,
        chatBase,
        signal: signal ?? AbortSignal.timeout(CHAT_TIMEOUT_MS),
        fetchImpl,
      })
    } catch (error) {
      const mapped = asApiError(error)
      return errorResponse(mapped.status || 503, mapped.code || CODES.upstreamUnavailable, mapped.message)
    }

    if (!upstream.ok) {
      const text = await upstream.text().catch(() => "")
      const mapped = classifyUpstream(upstream.status, text, { model: modelDef.id })
      const headers = {}
      if (mapped.signIn) headers["x-magpie-sign-in"] = mapped.signIn
      return errorResponse(mapped.status, mapped.code, mapped.message, headers)
    }

    const reader = upstream.body?.getReader?.() ?? null
    let upstreamClosed = false
    const cancelUpstream = () => {
      if (!reader || upstreamClosed) return
      upstreamClosed = true
      try { reader.cancel()?.catch?.(() => {}) } catch { /* ignore */ }
    }

    const modelLabel = String(rawModel ?? modelDef.id)
    if (wantsStream) {
      return new Response(
        sseToOpenAI({ source: textChunks(reader), model: modelLabel, promptChars: characters, includeUsage, onCancel: cancelUpstream }),
        { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" } },
      )
    }

    try {
      const content = await collectText(textChunks(reader))
      const usage = {
        prompt_tokens: Math.max(1, Math.round(characters / 4)),
        completion_tokens: Math.max(1, Math.round(content.length / 4)),
      }
      usage.total_tokens = usage.prompt_tokens + usage.completion_tokens
      return new Response(
        JSON.stringify({
          id: `chatcmpl-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: modelLabel,
          choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
          usage,
        }),
        { status: 200, headers: { "content-type": "application/json; charset=utf-8" } },
      )
    } catch (error) {
      const mapped = asApiError(error)
      return errorResponse(mapped.status || 502, mapped.code || CODES.upstreamError, mapped.message)
    }
  }

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {
        name: PROVIDER_NAME,
        npm: SDK,
        api: chatBase,
        models: staticTable({ subscribed: false }),
        // duck.ai 自带搜索：留给 magpie 手动指定为搜索模型（chat 协议不适用 searches:true）
      }
      void loadCatalog()
      return cfg.provider[PROVIDER]
    },

    auth: {
      provider: PROVIDER,
      maxConcurrency: 1,

      methods: [
        {
          type: "oauth",
          label: "免登录匿名启用",
          async authorize() {
            return {
              url: "",
              opened: true,
              method: "auto",
              instructions:
                "免登录通道无需任何账号。首次使用若遇到「需要人机验证」，请在与 magpie 相同网络出口的浏览器里打开 duck.ai 聊天页解一次验证即可。",
              async callback() {
                return {
                  type: "success",
                  access: ANON_ACCESS,
                  refresh: "",
                  expires: NO_EXPIRY,
                  accountId: `anon-${randomUUID().slice(0, 4)}`,
                  uid: "duckduckai-anon",
                }
              },
            }
          },
        },
        {
          type: "oauth",
          label: "Duck 订阅 Token（解锁付费模型）",
          prompts: [
            {
              type: "password",
              key: "accessToken",
              message: "duck.ai 订阅 access token（浏览器 DevTools 里 GET /duckchat/v1/status 的 JWT，或 duck.ai 页面 auth/token 响应）",
              validate: (v) => (String(v ?? "").trim().split(".").length >= 2 ? undefined : "需要形如 xxx.yyy.zzz 的 JWT"),
            },
            {
              type: "password",
              key: "refreshCookie",
              message: "ddg_auth_refresh_token cookie（可选，用于自动续期；不填则 4 小时后需重新登录）",
            },
          ],
          async authorize(inputs = {}) {
            const token = String(inputs.accessToken ?? "").trim()
            const meta = subscriptionMeta(token)
            if (!meta || !subscriptionValid(meta)) {
              return { type: "failed", error: "token 无效、已过期（JWT exp），或不含 Duck.ai 订阅 entitlement（plus/pro）" }
            }
            return {
              url: "",
              opened: true,
              method: "auto",
              instructions: `已校验订阅：${meta.email || "未知账号"}（${meta.entitlements.join("/")}）。付费模型已解锁。`,
              async callback() {
                return {
                  type: "success",
                  access: token,
                  refresh: String(inputs.refreshCookie ?? "").trim(),
                  expires: meta.expires,
                  accountId: meta.accountId,
                  metadata: { tier: meta.entitlements.join("/") },
                }
              },
            }
          },
        },
      ],

      // 订阅 token 续期（magpie 钩子；匿名账号 expires=0 不触发）
      refreshLead: 10 * 60 * 1000,
      async refresh(auth) {
        if (!auth || auth.type !== "oauth") return undefined
        const refreshCookie = String(auth.refresh ?? "").trim()
        if (!refreshCookie) {
          // 无 refresh cookie：4h 到期后由 401 → signIn expired 引导重新登录
          return undefined
        }
        const t = await refreshSubscriptionToken(refreshCookie, { fetchImpl })
        return { access: t.access, expires: t.expires }
      },

      // 用量：匿名账号显示信任状态指引；订阅账号显示 fixedCostWindowUsage 窗口
      async usage(getAuth) {
        const { auth, meta, authorization } = await authOf(getAuth)
        if (!auth) return { error: "未登录", windows: [] }

        // 卡片按钮：打开 duck.ai 解验证（所有账号都有）
        const actions = typeof _input?.magpie?.cardActions === "boolean" && _input.magpie.cardActions
          ? [{ id: "open-duckai", label: "打开 Duck.ai 解锁" }]
          : undefined

        try {
          const res = await fetchImpl(`${chatBase}${STATUS_PATH}`, {
            headers: {
              accept: "application/json",
              "user-agent": userAgent,
              referer: "https://duck.ai/",
              origin: "https://duck.ai",
              "x-vqd-accept": "1",
              "x-vqd-hash-1": "initial",
              "sec-fetch-mode": "cors",
              ...(authorization ? { authorization } : {}),
            },
            signal: AbortSignal.timeout(CATALOGUE_TIMEOUT_MS),
          })
          const json = await res.json().catch(() => null)
          const windowsRaw = json?.fixedCostWindowUsage?.windows
          if (Array.isArray(windowsRaw) && windowsRaw.length > 0) {
            return {
              plan: meta?.entitlements?.join("/").toUpperCase() || undefined,
              user: meta?.email || undefined,
              windows: windowsRaw.map((w) => ({
                name: String(w.id ?? w.label ?? "window"),
                used: Number(w.percentUsed) || 0,
                resetsAt: w.resetAt || undefined,
                span: WINDOW_SPAN[String(w.id)] || undefined,
                aside: w.isBypassable === true || undefined,
              })),
              ...(actions ? { actions } : {}),
            }
          }
          // 匿名/免费身份：无额度字段——显示信任窗口指引
          return {
            user: meta?.email || ANON_LABEL,
            error: "匿名通道无固定额度；若 418 请点下方按钮打开 duck.ai 解一次验证",
            ...(actions ? { actions } : {}),
          }
        } catch (error) {
          return { error: `读取用量失败：${String(error?.message ?? error).slice(0, 120)}`, ...(actions ? { actions } : {}) }
        }
      },

      // 卡片操作：打开 duck.ai（用户在浏览器解验证，信任窗口按出口 IP 生效）
      async action(_getAuth, _provider, { id }) {
        if (id === "open-duckai") return { url: DUCKAI_CHAT_URL }
        return { message: "未知操作" }
      },

      async loader(getAuth) {
        const { authorization } = await authOf(getAuth)
        return {
          baseURL: chatBase,
          apiKey: "",
          headers: {},
          async fetch(input, init) {
            const url = urlOf(input)
            const method = String(init?.method ?? "GET").toUpperCase()
            let pathname = url
            try { pathname = new URL(url).pathname } catch { /* keep raw */ }

            // /models 由插件目录回答（动态目录 + 静态 fallback）
            if (method === "GET" && /\/models\/?$/.test(pathname)) {
              const { auth } = await authOf(getAuth)
              const meta = auth ? authMetaOf(auth) : null
              const entitlements = entitlementsToPaidIds(meta) // 付费模型 id 列表
              const table = modelTable({ paidIds: entitlements })
              const data = Object.values(table).map((m) => ({ id: m.id, object: "model", created: 0, owned_by: PROVIDER, name: m.name }))
              return new Response(JSON.stringify({ object: "list", data }), {
                status: 200,
                headers: { "content-type": "application/json; charset=utf-8" },
              })
            }

            if (!(method === "POST" && /\/chat\/completions\/?$/.test(pathname))) {
              return errorResponse(501, CODES.notImplemented, `本插件只处理 /chat/completions 与 /models；收到 ${method} ${pathname}`)
            }

            let body
            try {
              const raw = await bodyTextOf(input, init)
              body = raw ? JSON.parse(raw) : {}
            } catch {
              return errorResponse(400, CODES.invalidRequest, "请求体不是有效 JSON")
            }

            const signals = [init?.signal].filter(Boolean)
            const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0]

            const { auth } = await authOf(getAuth)
            const meta = auth ? authMetaOf(auth) : null
            const entitlements = entitlementsToPaidIds(meta) // 付费模型 id 列表
            return relayChat({ body, signal, authorization, entitlements })
          },
        }
      },
    },

    provider: {
      id: PROVIDER,
      async models(_provider, { auth } = {}) {
        await loadCatalog()
        const meta = auth ? authMetaOf(auth) : null
        const entitlements = entitlementsToPaidIds(meta) // 付费模型 id 列表
        return modelTable({ paidIds: entitlements })
      },
    },
  }
}

export const _internal = {
  authMetaOf,
  reasoningEffortFor,
  WINDOW_SPAN,
}
