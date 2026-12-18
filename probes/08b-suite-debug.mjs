// 探针 8b：按 suite 归因 418 —— 三次请求分别抽到 vz95n/pxjzr/q7klm 都被拒
// 说明不是单个 suite 算错，而是「所有 suite 都被拒」→ 判定在更外层（payload 结构或链路）。
// 深度分析 §2.2 真机链路的关键差异点：
//  1. /status 请求带 x-ddg-journey-id + anon cookies —— 我们没带 journey-id！
//  2. 浏览器的挑战消费是「滚动」的：/status 响应头挑战 → 求解 → chat。
//     我们同款流程。但真机 /status 还带了 journey-id 头。
// 试验：/status 与 /chat 都带 x-ddg-journey-id（随机 uuid）。
import { JSDOM } from "jsdom";
import { ProxyAgent, setGlobalDispatcher } from "undici";
import { createHash, randomUUID } from "node:crypto";

setGlobalDispatcher(new ProxyAgent(process.env.HTTPS_PROXY || "http://127.0.0.1:7897"));

const UA_143 = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const journeyId = randomUUID();

const PAGE_HTML = `<!DOCTYPE html><html><head></head><body><div id="content"></div>
<iframe id="jsa" sandbox="allow-scripts allow-same-origin" srcdoc='<meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; script-src &apos;unsafe-inline&apos;;"></meta>'></iframe>
</body></html>`;

function layoutShims(win) {
  const proto = win.Element.prototype;
  Object.defineProperties(proto, {
    offsetWidth: { get: function () { return this.isConnected !== false ? 100 : 0; } },
    offsetHeight: { get: function () { return this.isConnected !== false ? 100 : 0; } },
    scrollHeight: { get: function () { return this.isConnected !== false ? 100 : 0; } },
    getBoundingClientRect: { value: function () { const ok = this.isConnected !== false; return { x: 0, y: 0, width: ok ? 100 : 0, height: ok ? 100 : 0, top: 0, left: 0, right: ok ? 100 : 0, bottom: ok ? 100 : 0, toJSON() {} }; } },
  });
}

async function solve(challengeB64, feVersion) {
  const source = Buffer.from(challengeB64, "base64").toString("utf-8");
  const dom = new JSDOM(PAGE_HTML, { url: "https://duck.ai/", resources: { userAgent: UA_143 }, pretendToBeVisual: true, runScripts: "outside-only" });
  const { window } = dom;
  window.__DDG_BE_VERSION__ = feVersion.tag;
  window.__DDG_FE_CHAT_HASH__ = feVersion.sha;
  const iframe = window.document.getElementById("jsa");
  layoutShims(iframe.contentWindow);
  const result = await iframe.contentWindow.eval(source);
  const clientHashes = await Promise.all((result.client_hashes ?? []).map(async (s) => createHash("sha256").update(Buffer.from(String(s), "utf-8")).digest("base64")));
  const stack = new Error().stack.split("\n").slice(1, 6).join("\n");
  const payload = { ...result, client_hashes: clientHashes, meta: { ...(result.meta ?? {}), origin: "https://duck.ai", stack, duration: String(Date.now() % 100) } };
  dom.window.close();
  return Buffer.from(JSON.stringify(payload), "utf-8").toString("base64");
}

const home = await fetch("https://duck.ai/", { headers: { "user-agent": UA_143, "x-ddg-journey-id": journeyId }, signal: AbortSignal.timeout(20000) });
const html = await home.text();
const feVersion = { tag: html.match(/data-version-tag="([^"]+)"/)?.[1] ?? "", sha: html.match(/data-version-sha="([^"]+)"/)?.[1] ?? "" };

const st = await fetch("https://duck.ai/duckchat/v1/status", {
  headers: { "user-agent": UA_143, accept: "application/json", "x-vqd-accept": "1", "x-vqd-hash-1": "initial", "x-ddg-journey-id": journeyId, referer: "https://duck.ai/", origin: "https://duck.ai" },
  signal: AbortSignal.timeout(20000),
});
const challenge = st.headers.get("x-vqd-hash-1");
console.log(`status: ${st.status}, challenge: ${challenge ? challenge.length : 0}`);

const solved = await solve(challenge, feVersion);
console.log(`solved: ${solved.length}`);

const body = JSON.stringify({
  model: "mistral-small-2603",
  messages: [{ role: "user", content: "Reply with exactly: pong" }],
  canUseTools: false, canUseWebSearch: false, canUseApproxLocation: null,
  canDelegateImageGeneration: null, canUploadFiles: false,
  replySuggestionsVersion: 1, canShowGreeting: false, reasoningEffort: "none",
});
const res = await fetch(CHAT_URL(), {
  method: "POST",
  headers: {
    "content-type": "application/json", accept: "text/event-stream", "user-agent": UA_143,
    "sec-fetch-mode": "cors", "x-vqd-hash-1": solved, "x-ddg-journey-id": journeyId,
  },
  body, signal: AbortSignal.timeout(60000),
});
const text = (await res.text()).slice(0, 300).replace(/\s+/g, " ");
console.log(`CHAT: ${res.status} | ${text}`);

function CHAT_URL() { return "https://duck.ai/duckchat/v1/chat"; }
