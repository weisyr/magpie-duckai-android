// 探针 2b：信任窗口轮询 —— 等待灰宝在浏览器里解完验证
// 每 20s 用纯 Node 四头发一次最小 chat 请求，最多 15 分钟。
// 200 = 信任窗口已开（路线验证成功）；418 = 继续等；其他 = 记录并继续。
let setGlobalDispatcher = null, ProxyAgent = null;
try {
  const undici = await import("undici");
  ProxyAgent = undici.ProxyAgent; setGlobalDispatcher = undici.setGlobalDispatcher;
  setGlobalDispatcher(new ProxyAgent(process.env.HTTPS_PROXY || "http://127.0.0.1:7897"));
} catch { process.env.NODE_USE_ENV_PROXY = "1"; }

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const CHAT = "https://duck.ai/duckchat/v1/chat";
const body = JSON.stringify({
  model: "mistral-small-2603", // 最轻的模型，省配额
  messages: [{ role: "user", content: "Reply with exactly: pong" }],
  canUseTools: false, canUseWebSearch: false, canUseApproxLocation: null,
  canDelegateImageGeneration: null, canUploadFiles: false,
  replySuggestionsVersion: 1, canShowGreeting: false, reasoningEffort: "none",
});

const deadline = Date.now() + 30 * 60_000;
let n = 0;
while (Date.now() < deadline) {
  n++;
  const t0 = Date.now();
  try {
    const res = await fetch(CHAT, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream", "user-agent": UA, "sec-fetch-mode": "cors" },
      body,
      signal: AbortSignal.timeout(45000),
    });
    const text = (await res.text()).slice(0, 300).replace(/\s+/g, " ");
    console.log(`[${new Date().toISOString().slice(11, 19)}] #${n} HTTP ${res.status} ${Date.now() - t0}ms ${text.slice(0, 160)}`);
    if (res.ok) { console.log("TRUST_WINDOW_OPEN"); process.exit(0); }
  } catch (e) {
    console.log(`[${new Date().toISOString().slice(11, 19)}] #${n} ERR ${e.cause?.code || e.name}`);
  }
  await new Promise(r => setTimeout(r, 30000));
}
console.log("TIMEOUT_NO_TRUST");
process.exit(1);
