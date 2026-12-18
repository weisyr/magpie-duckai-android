// 探针 6：头矩阵 —— 逐组加头，定位 418 ERR_BN_LIMIT 的判定来源
// 假设：上游校验的不是「信任窗口」单一条件，而是头组合（UA 新鲜度 / sec-fetch 全家桶 / x-fe-version）。
// 每组只发 1 次请求，间隔 3s，避免触发频控叠加。
let setG = null;
try {
  const u = await import("undici");
  setG = () => u.setGlobalDispatcher(new u.ProxyAgent(process.env.HTTPS_PROXY || "http://127.0.0.1:7897"));
  setG();
} catch { process.env.NODE_USE_ENV_PROXY = "1"; }

const UA_141 = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const CHAT = "https://duck.ai/duckchat/v1/chat";

const body = JSON.stringify({
  model: "mistral-small-2603",
  messages: [{ role: "user", content: "Reply with exactly: pong" }],
  canUseTools: false, canUseWebSearch: false, canUseApproxLocation: null,
  canDelegateImageGeneration: null, canUploadFiles: false,
  replySuggestionsVersion: 1, canShowGreeting: false, reasoningEffort: "none",
});

// 先取首页 x-fe-version
let feVersion = "";
try {
  const home = await fetch("https://duck.ai/", {
    headers: { "user-agent": UA_141 },
    signal: AbortSignal.timeout(15000),
  });
  const html = await home.text();
  const tag = html.match(/data-version-tag="([^"]+)"/)?.[1] ?? "";
  const sha = html.match(/data-version-sha="([^"]+)"/)?.[1] ?? "";
  feVersion = tag && sha ? `${tag}-${sha}` : "";
  console.log(`x-fe-version: ${feVersion || "(not found)"}\n`);
} catch (e) {
  console.log(`homepage fetch failed: ${e.message}\n`);
}

const variants = [
  { name: "A. 四头（bai666 基线）", headers: { "content-type": "application/json", accept: "text/event-stream", "user-agent": UA_141, "sec-fetch-mode": "cors" } },
  { name: "B. +sec-fetch 全家桶", headers: { "content-type": "application/json", accept: "text/event-stream", "user-agent": UA_141, "sec-fetch-mode": "cors", "sec-fetch-site": "same-origin", "sec-fetch-dest": "empty", "sec-ch-ua": '"Chromium";v="141", "Not=A?Brand";v="24"', "sec-ch-ua-mobile": "?0", "sec-ch-ua-platform": '"Windows"' } },
  { name: "C. +origin/referer", headers: { "content-type": "application/json", accept: "text/event-stream", "user-agent": UA_141, "sec-fetch-mode": "cors", origin: "https://duck.ai", referer: "https://duck.ai/" } },
  { name: "D. B+C+x-fe-version", headers: { "content-type": "application/json", accept: "text/event-stream", "user-agent": UA_141, "sec-fetch-mode": "cors", "sec-fetch-site": "same-origin", "sec-fetch-dest": "empty", origin: "https://duck.ai", referer: "https://duck.ai/", ...(feVersion ? { "x-fe-version": feVersion } : {}) } },
  { name: "E. D+accept-language/enc", headers: { "content-type": "application/json", "accept": "text/event-stream", "accept-language": "en-US,en;q=0.9", "accept-encoding": "gzip, deflate, br, zstd", "user-agent": UA_141, "sec-fetch-mode": "cors", "sec-fetch-site": "same-origin", "sec-fetch-dest": "empty", origin: "https://duck.ai", referer: "https://duck.ai/", ...(feVersion ? { "x-fe-version": feVersion } : {}) } },
];

for (const v of variants) {
  const t0 = Date.now();
  try {
    const res = await fetch(CHAT, { method: "POST", headers: v.headers, body, signal: AbortSignal.timeout(30000) });
    const text = (await res.text()).slice(0, 150).replace(/\s+/g, " ");
    const vqd = res.headers.get("x-vqd-hash-1");
    console.log(`${v.name}: HTTP ${res.status} ${Date.now() - t0}ms vqd=${vqd ? "y" : "n"} | ${text}`);
    if (res.ok) { console.log(">>> SUCCESS with this header set"); break; }
  } catch (e) {
    console.log(`${v.name}: ERR ${e.cause?.code || e.message}`);
  }
  await new Promise(r => setTimeout(r, 3000));
}
