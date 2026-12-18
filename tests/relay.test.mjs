// magpie-duckai: relay（SSE 解析）单测 —— fixture 回放，零网络
import { test } from "node:test"
import assert from "node:assert/strict"
import { frames, readFrame, stripMarkers, sseToOpenAI, collectText, estimateUsage, textChunks } from "../src/relay.mjs"

function sseSource(lines) {
  return (async function* () {
    for (const line of lines) yield line + "\n"
  })()
}

test("frames: splits data lines, skips event/id/comments", async () => {
  const out = []
  for await (const f of frames(sseSource(["event: add", "id: 1", ": ping", "data: hello", "", "data: world"]))) out.push(f)
  assert.deepEqual(out, ["hello", "world"])
})

test("frames: handles CRLF", async () => {
  const out = []
  for await (const f of frames(sseSource(["data: a\r\ndata: b\r\n"]))) out.push(f)
  assert.deepEqual(out, ["a", "b"])
})

test("readFrame: text frame from message object", () => {
  const r = readFrame('{"message":"hi there","role":"assistant"}')
  assert.equal(r.kind, "text")
  assert.equal(r.text, "hi there")
})

test("readFrame: control markers stripped, [DONE] terminal", () => {
  assert.equal(stripMarkers("[PING][CHAT_TITLE: t]hello[DONE]"), "hello")
  const r = readFrame("[DONE]")
  assert.equal(r.kind, "terminal")
})

test("readFrame: error frames detected", () => {
  const r = readFrame('{"action":"error","status":418,"type":"ERR_CHALLENGE"}')
  assert.equal(r.kind, "error")
  assert.equal(r.payload.type, "ERR_CHALLENGE")
})

test("readFrame: reasoning frame passes through", () => {
  const r = readFrame('{"reasoning":"thinking...","role":"assistant"}')
  assert.equal(r.kind, "reasoning")
  assert.equal(r.reasoning, "thinking...")
})

test("readFrame: plain text chunk", () => {
  const r = readFrame("plain delta")
  assert.equal(r.kind, "text")
  assert.equal(r.text, "plain delta")
})

test("sseToOpenAI: full stream → OpenAI chunks with role/content/finish/usage/DONE", async () => {
  const src = sseSource([
    '{"message":"Hel","role":"assistant"}',
    '{"message":"lo"}',
    "[DONE]",
  ])
  const stream = sseToOpenAI({ source: src, model: "m", promptChars: 40, includeUsage: true })
  const reader = stream.getReader()
  let raw = ""
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    raw += new TextDecoder().decode(value)
  }
  const chunks = raw.split("\n\n").filter((s) => s.startsWith("data: ") && s !== "data: [DONE]")
  const parsed = chunks.map((s) => JSON.parse(s.slice(6)))
  assert.equal(parsed[0].choices[0].delta.role, "assistant")
  assert.equal(parsed[1].choices[0].delta.content, "Hel")
  assert.equal(parsed[2].choices[0].delta.content, "lo")
  const finish = parsed.find((c) => c.choices[0]?.finish_reason === "stop")
  assert.ok(finish)
  const usage = parsed.find((c) => c.usage)
  assert.ok(usage.usage.total_tokens >= 1)
  assert.ok(raw.endsWith("data: [DONE]\n\n"))
})

test("sseToOpenAI: reasoning before content", async () => {
  const src = sseSource(['{"reasoning":"plan"}', '{"message":"answer"}', "[DONE]"])
  const stream = sseToOpenAI({ source: src, model: "m" })
  const raw = await new Response(stream).text()
  assert.match(raw, /reasoning_content/)
  assert.match(raw, /"content":"answer"/)
})

test("sseToOpenAI: upstream error frame → error data chunk, stream still closes", async () => {
  const src = sseSource(['{"action":"error","status":418,"type":"ERR_CHALLENGE"}', "[DONE]"])
  const stream = sseToOpenAI({ source: src, model: "m" })
  const raw = await new Response(stream).text()
  assert.match(raw, /ERR_CHALLENGE/)
  assert.ok(raw.endsWith("data: [DONE]\n\n"))
})

test("sseToOpenAI: empty answer gets explanatory note", async () => {
  const src = sseSource(["[PING]", "[DONE]"])
  const stream = sseToOpenAI({ source: src, model: "m" })
  const raw = await new Response(stream).text()
  assert.match(raw, /没有返回文本内容/)
})

test("collectText: non-stream aggregation", async () => {
  const src = sseSource(['{"message":"a"}', '{"message":"b"}', "[DONE]"])
  assert.equal(await collectText(src), "ab")
})

test("estimateUsage: chars/4, minimum 1", () => {
  assert.deepEqual(estimateUsage(0, 0), { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 })
  assert.equal(estimateUsage(100, 50).total_tokens, 38)
})
