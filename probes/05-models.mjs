// 探针 5：模型目录 + 全量头样本采集（fixture 素材）
// GET /duckchat/v1/models 需要浏览器头；用与 status 相同的头测试。
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
try {
  const { ProxyAgent, setGlobalDispatcher } = await import("undici");
  setGlobalDispatcher(new ProxyAgent(process.env.HTTPS_PROXY || "http://127.0.0.1:7897"));
} catch { process.env.NODE_USE_ENV_PROXY = "1"; }

const res = await fetch("https://duck.ai/duckchat/v1/models", {
  headers: {
    "user-agent": UA,
    accept: "application/json",
    referer: "https://duck.ai/",
    origin: "https://duck.ai",
    "x-vqd-accept": "1",
    "x-vqd-hash-1": "initial",
    "sec-fetch-mode": "cors",
  },
  signal: AbortSignal.timeout(15000),
});
const text = await res.text();
console.log(`HTTP ${res.status}`);
console.log(text.slice(0, 3000));
