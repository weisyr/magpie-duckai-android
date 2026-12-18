// 探针 12c：插件真链路终验（最终配方版）
// 链路 = Bun 宿主加载 index.mjs → loader.fetch(OpenAI 格式) → buildHistory →
//        ChallengeManager 求挑战（宿主 fetch 走 /status）→ curl_cffi 子进程发 chat（无 x-fe-version）
// 期望：HTTP 200 + SSE 流里有 "pong"
const hooks = (await import("../index.mjs")).DuckDuckAiPlugin;
const plugin = await hooks({}, {});

const cfg = {};
await plugin.config(cfg);
console.log("provider:", Object.keys(cfg.provider ?? {}));

const anonAuth = { type: "oauth", access: "anonymous", expires: 0 };
const loader = await plugin.auth.loader(async () => anonAuth);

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

if (res.status !== 200) {
  console.log(await res.text().catch(() => "(no body)"));
  process.exit(1);
}

const reader = res.body.getReader();
const decoder = new TextDecoder();
let raw = "";
for (;;) {
  const { value, done } = await reader.read();
  if (done) break;
  raw += decoder.decode(value, { stream: true });
}
try { await reader.cancel(); } catch {}
const { writeFileSync } = await import("node:fs");
writeFileSync("C:/Users/Robin/AppData/Local/Temp/e2e-raw-sse.txt", raw);
// 断言要拼 delta content（上游把词拆多帧，"p"+"ong"——原文里没有连续 "pong" 字面量）
const joined = [...raw.matchAll(/"content":"([^"]*)"/g)].map((m) => m[1]).join("");
console.log("---SSE head---");
console.log(raw.slice(0, 600));
console.log(`raw total ${raw.length} chars, joined message: "${joined}"`);
console.log(/pong/i.test(joined) ? "\n*** E2E SUCCESS: model replied pong (final recipe through plugin) ***" : "\n(e2e stream captured; check content above)");
process.exit(/pong/i.test(joined) ? 0 : 2);
