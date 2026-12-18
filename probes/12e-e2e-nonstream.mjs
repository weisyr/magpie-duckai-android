// 探针 12e：非流式路径（stream:false → collectText → chat.completion JSON）
const hooks = (await import("../index.mjs")).DuckDuckAiPlugin;
const plugin = await hooks({}, {});
const cfg = {};
await plugin.config(cfg);
const anonAuth = { type: "oauth", access: "anonymous", expires: 0 };
const loader = await plugin.auth.loader(async () => anonAuth);

const res = await loader.fetch("https://duck.ai/v1/chat/completions", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    model: "duckduckai/mistral-small-2603",
    messages: [{ role: "user", content: "Reply with exactly: pong" }],
    stream: false,
  }),
});
console.log(`HTTP ${res.status} ct=${res.headers.get("content-type")}`);
const json = await res.json();
const msg = json?.choices?.[0]?.message?.content ?? "";
const usage = json?.usage;
console.log(`content: "${msg}"`);
console.log(`usage: ${JSON.stringify(usage)}`);
process.exit(/pong/i.test(msg) && usage?.total_tokens > 0 ? 0 : 2);
