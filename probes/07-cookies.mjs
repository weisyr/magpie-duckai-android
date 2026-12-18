// 探针 7：浏览器 cookie 矩阵 —— 测 dph / duck.ai 设备 cookie 是否是 418 的判定源
// 灰宝浏览器无验证可用，但探针 418 → 差异大概率在 cookie 或 UA 新鲜度。
// 本探针只测「无 cookie vs 拿到 dph 后」的差异，不读用户浏览器。
let sg = null;
try {
  const u = await import("undici");
  sg = new u.ProxyAgent(process.env.HTTPS_PROXY || "http://127.0.0.1:7897");
  u.setGlobalDispatcher(sg);
} catch { process.env.NODE_USE_ENV_PROXY = "1"; }

const UA_141 = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const UA_143 = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const CHAT = "https://duck.ai/duckchat/v1/chat";

const body = JSON.stringify({
  model: "mistral-small-2603",
  messages: [{ role: "user", content: "Reply with exactly: pong" }],
  canUseTools: false, canUseWebSearch: false, canUseApproxLocation: null,
  canDelegateImageGeneration: null, canUploadFiles: false,
  replySuggestionsVersion: 1, canShowGreeting: false, reasoningEffort: "none",
});

// 步骤 1：GET / 看响应头有没有 set-cookie（dph 等）
console.log("=== GET / response cookies ===");
const home = await fetch("https://duck.ai/", { headers: { "user-agent": UA_141 }, signal: AbortSignal.timeout(15000) });
const setCookies = typeof home.headers.getSetCookie === "function" ? home.headers.getSetCookie() : [];
for (const c of setCookies) console.log("  set-cookie:", c.slice(0, 120));
console.log(`  (total ${setCookies.length} cookies)\n`);

// 步骤 2：GET /duckchat/v1/status（带 initial 占位）看 set-cookie
console.log("=== GET /status response cookies ===");
const st = await fetch("https://duck.ai/duckchat/v1/status", {
  headers: { "user-agent": UA_141, accept: "application/json", "x-vqd-accept": "1", "x-vqd-hash-1": "initial", referer: "https://duck.ai/", origin: "https://duck.ai" },
  signal: AbortSignal.timeout(15000),
});
const sc2 = typeof st.headers.getSetCookie === "function" ? st.headers.getSetCookie() : [];
for (const c of sc2) console.log("  set-cookie:", c.slice(0, 120));
console.log(`  status=${st.status}, cookies=${sc2.length}\n`);

// 步骤 3：UA 新鲜度测试（Chrome 143 vs 141）
console.log("=== UA freshness ===");
for (const [name, ua] of [["Chrome 141", UA_141], ["Chrome 143", UA_143]]) {
  try {
    const res = await fetch(CHAT, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream", "user-agent": ua, "sec-fetch-mode": "cors" },
      body, signal: AbortSignal.timeout(30000),
    });
    const text = (await res.text()).slice(0, 120).replace(/\s+/g, " ");
    console.log(`${name}: HTTP ${res.status} | ${text}`);
  } catch (e) { console.log(`${name}: ERR ${e.cause?.code || e.message}`); }
  await new Promise(r => setTimeout(r, 3000));
}
