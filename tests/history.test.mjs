// magpie-duckai: history 单测
import { test } from "node:test"
import assert from "node:assert/strict"
import { buildHistory, clipText, toParts, foldSystem, trimParts } from "../src/history.mjs"
import { MAX_MESSAGE_CHARS, CONTEXT_BUDGET_CHARS } from "../src/context.mjs"

test("toParts: roles normalize, tool→user, empty dropped", () => {
  const parts = toParts([
    { role: "system", content: "be nice" },
    { role: "developer", content: "dev instr" },
    { role: "user", content: "hi" },
    { role: "assistant", content: "hello" },
    { role: "tool", content: "42" },
    { role: "user", content: "" },
  ])
  assert.deepEqual(parts.map((p) => p.role), ["system", "system", "user", "assistant", "user"])
  assert.match(parts[4].text, /^\[工具结果\]/)
})

test("toParts: content arrays flatten, images noted as omitted (M1)", () => {
  const parts = toParts([
    { role: "user", content: [{ type: "text", text: "look" }, { type: "image_url", image_url: { url: "data:..." } }] },
  ])
  assert.match(parts[0].text, /look/)
  assert.match(parts[0].text, /图片已省略/)
})

test("toParts: tool_calls summarized", () => {
  const parts = toParts([
    { role: "assistant", content: "", tool_calls: [{ function: { name: "read_file", arguments: '{"path":"a.txt"}' } }] },
  ])
  assert.match(parts[0].text, /调用工具 read_file/)
})

test("foldSystem: system joined into first user", () => {
  const folded = foldSystem([
    { role: "system", text: "S1" },
    { role: "system", text: "S2" },
    { role: "user", text: "Q" },
    { role: "assistant", text: "A" },
  ])
  assert.equal(folded.length, 2)
  assert.equal(folded[0].role, "user")
  assert.match(folded[0].text, /^S1\n\nS2\n\nQ/)
})

test("clipText: middle ellipsis keeps head+tail", () => {
  const s = "x".repeat(500)
  const clipped = clipText(s, 100)
  assert.ok(clipped.length <= 100)
  assert.match(clipped, /中间省略/)
  assert.ok(clipped.startsWith("x"))
  assert.ok(clipped.endsWith("x"))
})

test("trimParts: budget respected, omission note added", () => {
  const parts = []
  for (let i = 0; i < 50; i++) parts.push({ role: i % 2 ? "assistant" : "user", text: `msg-${i}-` + "y".repeat(200) })
  const kept = trimParts(parts, { budget: 4000, maxMessage: 19000 })
  const total = kept.reduce((s, p) => s + p.text.length, 0)
  assert.ok(total <= 4000 + 200)
  assert.match(kept[0].text, /已省略/)
})

test("buildHistory: end-to-end shape is duck wire format", () => {
  const { history, characters } = buildHistory([
    { role: "system", content: "sys" },
    { role: "user", content: "q1" },
    { role: "assistant", content: "a1" },
    { role: "user", content: "q2" },
  ])
  assert.equal(history.length, 3)
  assert.deepEqual(history[0], { role: "user", content: [{ type: "text", text: "sys\n\nq1" }] })
  assert.deepEqual(history[1], { role: "assistant", content: [{ type: "text", text: "a1" }] })
  assert.ok(characters > 0)
})

test("buildHistory: single message under 19k passes untouched", () => {
  const long = "z".repeat(18000)
  const { history } = buildHistory([{ role: "user", content: long }])
  assert.equal(history[0].content[0].text.length, 18000)
})

test("buildHistory: single message over limit is clipped", () => {
  const long = "z".repeat(25000)
  const { history } = buildHistory([{ role: "user", content: long }])
  assert.ok(history[0].content[0].text.length <= MAX_MESSAGE_CHARS)
  assert.match(history[0].content[0].text, /中间省略/)
})
