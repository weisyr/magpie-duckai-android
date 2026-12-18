// magpie-duckai: models + auth 单测
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { staticTable, modelTable, resolveModel, adoptCatalog, catalogueStale, paidModelsForEntitlement, allModelIds, grantedEfforts } from "../src/models.mjs"

const FIXTURE = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/models-catalog.json", import.meta.url)), "utf-8"))
import { decodeJwtPayload, subscriptionMeta, subscriptionValid, entitlementsToPaidIds } from "../src/auth.mjs"

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj)).toString("base64url")
}

function makeJwt(payload) {
  return `x.${b64url(payload)}.sig`
}

test("staticTable: 6 free models with free flag + tags", () => {
  const t = staticTable({ subscribed: false })
  assert.equal(Object.keys(t).length, 6)
  for (const m of Object.values(t)) {
    assert.equal(m.free, true)
    assert.match(m.tag, /匿名可用/)
  }
  assert.equal(t["gpt-6-luna"].reasoning, true)
  assert.equal(t["mistral-small-2603"].reasoning, false)
})

test("staticTable: subscribed adds 4 paid models", () => {
  const t = staticTable({ subscribed: true })
  assert.equal(Object.keys(t).length, 10)
  assert.equal(t["gpt-5.6-terra"].free, undefined)
  assert.match(t["gpt-5.6-terra"].tag, /需订阅/)
})

test("paidModelsForEntitlement: plus ⊂ pro", () => {
  const plus = paidModelsForEntitlement("plus")
  const pro = paidModelsForEntitlement("pro")
  assert.equal(plus.length, 2)
  assert.equal(pro.length, 4)
  assert.ok(plus.every((id) => pro.includes(id)))
  assert.deepEqual(paidModelsForEntitlement("free"), [])
})

test("adoptCatalog: live catalog filters entityHasAccess + free flag", () => {
  const fixture = FIXTURE
    const ok = adoptCatalog(fixture)
  assert.equal(ok, true)
  const t = modelTable({ paidIds: [] })
  // 匿名视角：只应有免费模型
  const ids = Object.keys(t)
  assert.ok(ids.includes("gpt-6-luna"))
  assert.ok(ids.includes("claude-haiku-5-5")) // 实测目录里 haiku 5.5 是免费档
  assert.ok(!ids.includes("gpt-5.6-terra"))
  assert.ok(!ids.includes("claude-opus-5-5"))
})

test("adoptCatalog: subscribed user sees paid models from live catalog", () => {
  const fixture = FIXTURE
  adoptCatalog(fixture)
  const t = modelTable({ paidIds: ["gpt-5.6-terra", "gpt-5.6-sol", "claude-sonnet-5-5", "claude-opus-5-5"] })
  assert.ok(t["gpt-5.6-terra"])
  assert.ok(t["claude-opus-5-5"])
})

test("resolveModel: provider prefix stripped", () => {
  const m = resolveModel("duckduckai/gpt-6-luna", [])
  assert.ok(m)
  assert.equal(m.id, "gpt-6-luna")
  assert.equal(resolveModel("duckai/gpt-6-luna", []).id, "gpt-6-luna")
  assert.equal(resolveModel("nope/nope", []), null)
})

test("grantedEfforts: empty for unknown model shape", () => {
  assert.deepEqual(grantedEfforts({}), [])
  assert.deepEqual(grantedEfforts(null), [])
})

test("allModelIds: anonymous list excludes paid", () => {
  const ids = allModelIds([])
  assert.ok(!ids.includes("gpt-5.6-terra"))
  assert.equal(ids.length >= 6, true)
})

// ---- auth ----

test("decodeJwtPayload: happy path + garbage", () => {
  const payload = decodeJwtPayload(makeJwt({ email: "a@b.c", exp: 123, entitlements: [] }))
  assert.equal(payload.email, "a@b.c")
  assert.equal(decodeJwtPayload("not-a-jwt"), null)
  assert.equal(decodeJwtPayload(""), null)
})

test("subscriptionMeta: extracts email/exp/entitlements", () => {
  const now = Math.floor(Date.now() / 1000)
  const token = makeJwt({
    email: "duck@example.com",
    exp: now + 3600,
    entitlements: [{ product: "Duck.ai", name: "pro" }, { product: "Other", name: "plus" }],
  })
  const meta = subscriptionMeta(token)
  assert.equal(meta.email, "duck@example.com")
  assert.deepEqual(meta.entitlements, ["pro"])
  assert.equal(meta.accountId, "duck@example.com")
  assert.ok(subscriptionValid(meta))
})

test("subscriptionValid: expired token rejected", () => {
  const token = makeJwt({ email: "a@b.c", exp: Math.floor(Date.now() / 1000) - 10, entitlements: [{ product: "Duck.ai", name: "plus" }] })
  assert.equal(subscriptionValid(subscriptionMeta(token)), false)
})

test("subscriptionValid: no duck.ai entitlement rejected", () => {
  const token = makeJwt({ email: "a@b.c", exp: Math.floor(Date.now() / 1000) + 3600, entitlements: [{ product: "Other", name: "plus" }] })
  assert.equal(subscriptionValid(subscriptionMeta(token)), false)
})

test("entitlementsToPaidIds: pro unlocks all four", () => {
  const token = makeJwt({ email: "a@b.c", exp: Math.floor(Date.now() / 1000) + 3600, entitlements: [{ product: "Duck.ai", name: "pro" }] })
  const ids = entitlementsToPaidIds(subscriptionMeta(token))
  assert.equal(ids.length, 4)
})
