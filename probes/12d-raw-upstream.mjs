// 探针 12d：直接调 openChatStream，dump 原始上游字节流（绕过 relay，诊断空内容）
import { openChatStream } from "../src/upstream.mjs";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const res = await openChatStream({
  history: [{ role: "user", content: "Reply with exactly: pong" }],
  model: "mistral-small-2603",
  reasoningEffort: "none",
  webSearch: false,
  userAgent: UA,
  chatBase: "https://duck.ai",
  signal: AbortSignal.timeout(90000),
});
console.log(`UPSTREAM: ${res.status} ct=${res.headers.get("content-type")}`);
if (res.status !== 200) {
  console.log("BODY:", (await res.text()).slice(0, 400));
  process.exit(1);
}
const reader = res.body.getReader();
const decoder = new TextDecoder();
let raw = "";
for (;;) {
  const { value, done } = await reader.read();
  if (done) break;
  raw += decoder.decode(value, { stream: true });
  if (raw.length > 8000) break;
}
try { await reader.cancel(); } catch {}
console.log("---RAW UPSTREAM (first 1200 chars)---");
console.log(raw.slice(0, 1200));
console.log("---");
console.log("has assistant frame:", /"role":"assistant"/.test(raw), "| has message text:", /"message":"[^"]+"/.test(raw));
process.exit(0);
