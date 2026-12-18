// 探针 8：jsdom 求解 x-vqd-hash-1 挑战 → chat 200（方案 B 可行性）
// 流程照 duckai-cpa PROTOCOL.md §2：
//   1. GET / 取 x-fe-version
//   2. GET /duckchat/v1/status（x-vqd-hash-1: initial）→ 响应头 x-vqd-hash-1 = base64(挑战 JS)
//   3. jsdom 仿真页面（#jsa iframe + 布局 shim），在 iframe realm 内执行挑战
//   4. 后处理：client_hashes 逐个 SHA-256→base64；meta 补 origin/stack/duration；btoa(JSON)
//   5. POST /duckchat/v1/chat 带求解值 → 期望 200
//   6. 记录响应头下一个挑战（滚动）
import { JSDOM } from "jsdom";
import { ProxyAgent, setGlobalDispatcher } from "undici";
import { createHash } from "node:crypto";

setGlobalDispatcher(new ProxyAgent(process.env.HTTPS_PROXY || "http://127.0.0.1:7897"));

const UA_143 = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const CHAT = "https://duck.ai/duckchat/v1/chat";

// ---- 挑战求解（照 duckai-cpa §2.3-2.6）----

const PAGE_HTML = `<!DOCTYPE html><html><head></head><body>
<div id="content"></div>
<iframe id="jsa" sandbox="allow-scripts allow-same-origin" srcdoc='<meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; script-src &apos;unsafe-inline&apos;;"></meta>'></iframe>
</body></html>`;

function layoutShims(win) {
  // v2.62 做法：Element.prototype 级 shim（覆盖运行期新建的元素）
  const proto = win.Element.prototype;
  Object.defineProperties(proto, {
    offsetWidth: { get: function () { return this.ownerDocument && this.isConnected !== false ? 100 : 0; } },
    offsetHeight: { get: function () { return this.ownerDocument && this.isConnected !== false ? 100 : 0; } },
    offsetLeft: { get: () => 0 },
    offsetTop: { get: () => 0 },
    clientWidth: { get: function () { return this.ownerDocument && this.isConnected !== false ? 100 : 0; } },
    clientHeight: { get: function () { return this.ownerDocument && this.isConnected !== false ? 100 : 0; } },
    scrollHeight: { get: function () { return this.ownerDocument && this.isConnected !== false ? 100 : 0; } },
    scrollWidth: { get: function () { return this.ownerDocument && this.isConnected !== false ? 100 : 0; } },
  });
  proto.getBoundingClientRect = function () {
    const ok = this.ownerDocument && this.isConnected !== false;
    return { x: 0, y: 0, width: ok ? 100 : 0, height: ok ? 100 : 0, top: 0, left: 0, right: ok ? 100 : 0, bottom: ok ? 100 : 0, toJSON() {} };
  };
  proto.getClientRects = function () {
    const ok = this.ownerDocument && this.isConnected !== false;
    return ok ? [{ x: 0, y: 0, width: 100, height: 100, top: 0, left: 0, right: 100, bottom: 100 }] : [];
  };
}

async function solveChallenge(challengeB64, { userAgent, feVersion }) {
  const source = Buffer.from(challengeB64, "base64").toString("utf-8");
  const dom = new JSDOM(PAGE_HTML, {
    url: "https://duck.ai/",
    resources: { userAgent },
    pretendToBeVisual: true,
    runScripts: "outside-only",
  });
  const { window } = dom;
  window.__DDG_BE_VERSION__ = feVersion.tag;
  window.__DDG_FE_CHAT_HASH__ = feVersion.sha;
  const iframe = window.document.getElementById("jsa");
  layoutShims(iframe.contentWindow.Element ? iframe.contentWindow : window);
  // 挑战在 iframe realm 内执行
  const result = await iframe.contentWindow.eval(source);
  // 后处理
  const startedAt = Date.now();
  const clientHashes = await Promise.all(
    (result.client_hashes ?? []).map(async (s) => {
      const digest = createHash("sha256").update(Buffer.from(String(s), "utf-8")).digest();
      return digest.toString("base64");
    }),
  );
  const stack = new Error().stack.split("\n").slice(1, 6).join("\n");
  const payload = {
    ...result,
    client_hashes: clientHashes,
    meta: {
      ...(result.meta ?? {}),
      origin: "https://duck.ai",
      stack,
      duration: String(Date.now() - startedAt),
    },
  };
  dom.window.close();
  if (process.env.DUMP_SOLVED) {
    console.error("SOLVED PAYLOAD:", JSON.stringify(payload, null, 1).slice(0, 1200));
  }
  return Buffer.from(JSON.stringify(payload), "utf-8").toString("base64");
}

// ---- 主流程 ----

// 1. 首页版本
const home = await fetch("https://duck.ai/", { headers: { "user-agent": UA_143 }, signal: AbortSignal.timeout(20000) });
const html = await home.text();
const feVersion = {
  tag: html.match(/data-version-tag="([^"]+)"/)?.[1] ?? "",
  sha: html.match(/data-version-sha="([^"]+)"/)?.[1] ?? "",
};
console.log(`fe-version: ${feVersion.tag}-${feVersion.sha.slice(0, 12)}...`);

// 2. 取挑战
const st = await fetch("https://duck.ai/duckchat/v1/status", {
  headers: {
    "user-agent": UA_143, accept: "application/json", "x-vqd-accept": "1", "x-vqd-hash-1": "initial",
    referer: "https://duck.ai/", origin: "https://duck.ai",
  },
  signal: AbortSignal.timeout(20000),
});
const challenge1 = st.headers.get("x-vqd-hash-1");
console.log(`status: ${st.status}, challenge: ${challenge1 ? `${challenge1.length} chars` : "none"}`);
if (!challenge1) { console.log("NO CHALLENGE — abort"); process.exit(1); }

// 3. 求解
const t0 = Date.now();
const solved = await solveChallenge(challenge1, { userAgent: UA_143, feVersion });
console.log(`solved in ${Date.now() - t0}ms, payload ${solved.length} chars`);

// 4. chat 请求
const body = JSON.stringify({
  model: "mistral-small-2603",
  messages: [{ role: "user", content: "Reply with exactly: pong" }],
  canUseTools: false, canUseWebSearch: false, canUseApproxLocation: null,
  canDelegateImageGeneration: null, canUploadFiles: false,
  replySuggestionsVersion: 1, canShowGreeting: false, reasoningEffort: "none",
});
const res = await fetch(CHAT, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    accept: "text/event-stream",
    "user-agent": UA_143,
    "sec-fetch-mode": "cors",
    "x-vqd-hash-1": solved,
    ...(feVersion.tag ? { "x-fe-version": `${feVersion.tag}-${feVersion.sha}` } : {}),
  },
  body,
  signal: AbortSignal.timeout(60000),
});
const nextChallenge = res.headers.get("x-vqd-hash-1");
const text = (await res.text()).slice(0, 400).replace(/\s+/g, " ");
console.log(`\n>>> CHAT HTTP ${res.status}, next-challenge: ${nextChallenge ? "received" : "none"}`);
console.log(`body: ${text}`);
console.log(res.ok ? "\n*** SOLUTION B WORKS ***" : "\n*** still blocked ***");
