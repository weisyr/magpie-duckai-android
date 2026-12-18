// 探针 2a：无挑战纯 Node chat 请求（信任窗口路线的前半段验证）
// bai666 的 trust.mjs 说：浏览器解一次人机验证后，同 IP 纯 Node 四头请求能 200。
// 本探针不打开浏览器，先测「当前出口 IP 是否已有信任窗口」（可能本机日常浏览器已经解过）。
// 418 ERR_CHALLENGE = 需要人工解验证；200 = 信任窗口已开，路线直接通。
;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const CHAT = "https://duck.ai/duckchat/v1/chat";
try {
  const { ProxyAgent, setGlobalDispatcher } = await import("undici");
  setGlobalDispatcher(new ProxyAgent(process.env.HTTPS_PROXY || "http://127.0.0.1:7897"));
} catch {
  process.env.NODE_USE_ENV_PROXY = "1"; // Node 24: fetch 读 env 代理
}

const body = {
  model: "gpt-6-luna",
  messages: [{ role: "user", content: "Reply with exactly: pong" }],
  canUseTools: false,
  canUseWebSearch: false,
  canUseApproxLocation: null,
  canDelegateImageGeneration: null,
  canUploadFiles: false,
  replySuggestionsVersion: 1,
  canShowGreeting: false,
  reasoningEffort: "none",
};

const t0 = Date.now();
const res = await fetch(CHAT, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    accept: "text/event-stream",
    "user-agent": UA,
    "sec-fetch-mode": "cors",
  },
  body: JSON.stringify(body),
  signal: AbortSignal.timeout(60000),
});
const text = await res.text();
console.log(`HTTP ${res.status}  ${Date.now() - t0}ms  ct=${res.headers.get("content-type")}`);
console.log("x-vqd-hash-1(resp):", res.headers.get("x-vqd-hash-1") ? "present" : "absent");
const head = text.slice(0, 600).replace(/\s+/g, " ");
console.log("body[:600]:", head);
