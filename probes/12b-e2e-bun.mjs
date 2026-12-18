// 探针 12b：插件真链路终验（Bun 原生代理，不用 undici）
import { getChallengeManager } from "../src/upstream.mjs";

// Bun fetch 原生代理选项注入到 ChallengeManager
const proxyUrl = process.env.HTTPS_PROXY || "http://127.0.0.1:7897";
const proxiedFetch = (url, init = {}) => fetch(url, { ...init, proxy: proxyUrl });

const mgr = getChallengeManager({
  userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
  fetchImpl: proxiedFetch,
});

const t0 = Date.now();
const lease = await mgr.acquire({ reason: "e2e" });
const version = mgr.version || (await mgr.ensureVersion());
console.log(`challenge acquired ${Date.now() - t0}ms, suite/header len ok`);

const body = JSON.stringify({
  model: "mistral-small-2603",
  messages: [{ role: "user", content: "Reply with exactly: pong" }],
  canUseTools: false, canUseWebSearch: false, canUseApproxLocation: null,
  canDelegateImageGeneration: null, canUploadFiles: false,
  replySuggestionsVersion: 1, canShowGreeting: false, reasoningEffort: "none",
});

const res = await proxiedFetch("https://duck.ai/duckchat/v1/chat", {
  method: "POST",
  headers: {
    "content-type": "application/json", accept: "text/event-stream",
    "accept-language": "en-US,en;q=0.9",
    "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
    origin: "https://duck.ai", referer: "https://duck.ai/",
    "x-fe-version": version, "x-vqd-hash-1": lease.header,
  },
  body, signal: AbortSignal.timeout(60000),
});
lease.commit(res.headers);
lease.release();
console.log(`CHAT: ${res.status}`);
if (res.status === 418 || res.status === 429) await mgr.invalidate(`e2e:${res.status}`);

const reader = res.body.getReader();
const decoder = new TextDecoder();
let raw = "";
for (;;) {
  const { value, done } = await reader.read();
  if (done) break;
  raw += decoder.decode(value, { stream: true });
  if (raw.includes("[DONE]") || raw.length > 3000) break;
}
try { await reader.cancel(); } catch {}
console.log(raw.slice(0, 400));
console.log(/pong/i.test(raw) ? "\n*** E2E SUCCESS ***" : "\n(see stream above)");
