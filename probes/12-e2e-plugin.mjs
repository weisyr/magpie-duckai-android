// 探针 12：插件真链路终验 —— Bun 宿主 + src/ 全套模块（challenge chain + relay + history）
// 模拟 magpie loader.fetch 的完整路径：OpenAI 格式请求进 → SSE 出。
import { ProxyAgent, setGlobalDispatcher } from "undici";
try { setGlobalDispatcher(new ProxyAgent(process.env.HTTPS_PROXY || "http://127.0.0.1:7897")); } catch {}

const hooks = (await import("../index.mjs")).DuckDuckAiPlugin;
const plugin = await hooks({}, {});

// config hook
const cfg = {};
await plugin.config(cfg);
console.log("provider:", Object.keys(cfg.provider ?? {}));

// auth loader（匿名）
const anonAuth = { type: "oauth", access: "anonymous", expires: 0 };
const loader = await plugin.auth.loader(async () => anonAuth);

// OpenAI 格式 chat 请求（流式）
const body = JSON.stringify({
  model: "duckduckai/mistral-small-2603",
  messages: [{ role: "user", content: "Reply with exactly: pong" }],
  stream: true,
});
const t0 = Date.now();
const res = await loader.fetch("https://duck.ai/v1/chat/completions", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body,
});
console.log(`HTTP ${res.status} ${Date.now() - t0}ms ct=${res.headers.get("content-type")}`);

// 读 SSE 流
const reader = res.body.getReader();
const decoder = new TextDecoder();
let raw = "";
for (;;) {
  const { value, done } = await reader.read();
  if (done) break;
  raw += decoder.decode(value, { stream: true });
  if (raw.length > 4000) break;
}
try { await reader.cancel(); } catch {}
console.log("---SSE head---");
console.log(raw.slice(0, 500));
const hasPong = /pong/i.test(raw);
console.log(hasPong ? "\n*** E2E SUCCESS: model replied pong ***" : "\n(e2e stream captured; check content above)");
