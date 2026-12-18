// 探针 1：网络连通性 —— duck.ai 对本机出口的初始态度
// 用法：node probes/01-connectivity.mjs [direct|proxy]
//   direct = 不走代理（预期中国出口 451 或超时）
//   proxy  = 走 HTTPS_PROXY env（默认，出口美国）
// 只发 GET，不发 chat，不耗任何配额。

const mode = process.argv[2] || "proxy";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

const targets = [
  ["GET /", "https://duck.ai/"],
  ["GET /duckchat/v1/models", "https://duck.ai/duckchat/v1/models"],
  ["GET /duckchat/v1/status", "https://duck.ai/duckchat/v1/status"],
];

// Node 24: NODE_USE_ENV_PROXY=1 时 fetch 读 env；否则用 undici ProxyAgent
const dispatcher = mode === "direct" ? undefined : new URL("https://proxy").origin && undefined;
let fetchImpl = fetch;
if (mode === "proxy") {
  try {
    const { ProxyAgent, setGlobalDispatcher } = await import("undici");
    setGlobalDispatcher(new ProxyAgent(process.env.HTTPS_PROXY || "http://127.0.0.1:7897"));
  } catch {
    // undici 不可用时靠 env（需 NODE_USE_ENV_PROXY=1）
    process.env.NODE_USE_ENV_PROXY = "1";
  }
}

console.log(`# 探针 1: mode=${mode}  proxy=${process.env.HTTPS_PROXY || "(none)"}`);
for (const [name, url] of targets) {
  const t0 = Date.now();
  try {
    const res = await fetchImpl(url, {
      headers: { "user-agent": UA, accept: "application/json", referer: "https://duck.ai/" },
      signal: AbortSignal.timeout(15000),
    });
    const body = (await res.text().catch(() => "")).slice(0, 200);
    const fev = res.headers.get("x-fe-version") || "";
    console.log(`${name}: ${res.status} ${res.headers.get("content-type") || ""} ${Date.now() - t0}ms`);
    if (name.includes("status")) {
      const vqd = res.headers.get("x-vqd-hash-1");
      console.log(`  x-vqd-hash-1: ${vqd ? `present (${vqd.length} chars)` : "absent"}`);
      console.log(`  body: ${body.replace(/\s+/g, " ").slice(0, 150)}`);
    } else if (name === "GET /") {
      console.log(`  x-fe-version: ${fev}`);
    } else {
      console.log(`  body: ${body.replace(/\s+/g, " ").slice(0, 180)}`);
    }
  } catch (e) {
    console.log(`${name}: ERR ${e.cause?.code || e.name}: ${String(e.cause?.message || e.message).slice(0, 100)}`);
  }
}
