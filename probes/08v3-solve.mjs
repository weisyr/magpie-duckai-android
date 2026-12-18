// 探针 8v3：对齐 duckai-cpa v2.62 的全部已知细节
// 差异清单（对照 challenge.js 逐项）：
//   1. 首页提取 entry bundle 路径（/dist/duckai-dist/entry.duckai.<hash>.js）
//   2. stack 伪装两帧：`Error\nat l (<url>:2:2151366)\nat async <url>:2:1869472`
//   3. srcdoc 是完整 <!DOCTYPE html> 文档（含 head/meta/body），注入 head.innerHTML = CSP meta
//   4. /status 与 /chat 都带 x-fe-version + x-fe-signals（base64 {start,events,end}）
//   5. /status 带 accept-language；无 journey-id（文档 §2.2 有但网关默认 volatile）
import { JSDOM, VirtualConsole } from "jsdom";
import { ProxyAgent, setGlobalDispatcher } from "undici";
import { createHash, randomUUID } from "node:crypto";

setGlobalDispatcher(new ProxyAgent(process.env.HTTPS_PROXY || "http://127.0.0.1:7897"));

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const BASE = "https://duck.ai";

const JSA_IFRAME_SRCDOC =
  '<!DOCTYPE html>\n<html>\n<head>\n<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\';">\n</head>\n<body></body>\n</html>';
const JSA_CSP_META_HTML =
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\';">';
const PAGE_HTML = `<!doctype html><html><head></head><body><iframe id="jsa" sandbox="allow-scripts allow-same-origin" style="position: absolute; left: -9999px; top: -9999px;" srcdoc="${JSA_IFRAME_SRCDOC.replace(/"/g, "&quot;").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}"></iframe></body></html>`;

function installLayoutShims(win) {
  if (!win || !win.Element) return;
  const proto = win.Element.prototype;
  const hasBox = (el) => {
    try {
      if (!el || !el.ownerDocument || !el.isConnected) return false;
      const style = el.ownerDocument.defaultView?.getComputedStyle(el);
      if (style && style.display === "none") return false;
      return true;
    } catch { return false; }
  };
  Object.defineProperties(proto, {
    offsetWidth: { get() { return hasBox(this) ? 100 : 0; } },
    offsetHeight: { get() { return hasBox(this) ? 100 : 0; } },
    offsetLeft: { get() { return 0; } },
    offsetTop: { get() { return 0; } },
    clientWidth: { get() { return hasBox(this) ? 100 : 0; } },
    clientHeight: { get() { return hasBox(this) ? 100 : 0; } },
    scrollWidth: { get() { return hasBox(this) ? 100 : 0; } },
    scrollHeight: { get() { return hasBox(this) ? 100 : 0; } },
  });
  proto.getBoundingClientRect = function () {
    const ok = hasBox(this);
    return { x: 0, y: 0, width: ok ? 100 : 0, height: ok ? 100 : 0, top: 0, left: 0, right: ok ? 100 : 0, bottom: ok ? 100 : 0, toJSON() {} };
  };
  proto.getClientRects = function () { return hasBox(this) ? [{ width: 100, height: 100 }] : []; };
}

function feSignals() {
  const start = Date.now();
  return Buffer.from(JSON.stringify({ start, events: [{ name: "startNewChat_free", delta: 344 }, { name: "action", delta: Date.now() - start, trusted: true }], end: Date.now() - start }), "utf-8").toString("base64");
}

async function main() {
  // 1. 首页：版本 + entry bundle 路径
  const home = await fetch(`${BASE}/`, { headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "accept-language": "en-US,en;q=0.9" }, signal: AbortSignal.timeout(20000) });
  const html = await home.text();
  const entryPath = html.match(/\/dist\/duckai-dist\/entry\.duckai\.[a-f0-9]+\.js/)?.[0] ?? null;
  const tag = html.match(/data-version-tag=["']([^"']+)["']/)?.[1] ?? "";
  const sha = html.match(/data-version-sha=["']([^"']+)["']/)?.[1] ?? "";
  const version = `${tag}-${sha}`;
  console.log(`entry: ${entryPath}  version: ${version.slice(0, 40)}...`);

  // 2. /status 取挑战（带 x-fe-version + x-fe-signals）
  const st = await fetch(`${BASE}/duckchat/v1/status`, {
    headers: {
      "user-agent": UA, accept: "application/json", "accept-language": "en-US,en;q=0.9",
      origin: BASE, referer: `${BASE}/`,
      "x-vqd-accept": "1", "x-vqd-hash-1": "initial",
      "x-fe-version": version, "x-fe-signals": feSignals(),
    },
    signal: AbortSignal.timeout(20000),
  });
  const challenge = st.headers.get("x-vqd-hash-1");
  console.log(`status: ${st.status}, challenge: ${challenge?.length ?? 0}`);

  // 3. 求解（v2.62 仿真）
  const code = Buffer.from(challenge, "base64").toString("utf-8");
  const vc = new VirtualConsole();
  const dom = new JSDOM(PAGE_HTML, { url: `${BASE}/`, resources: { userAgent: UA }, pretendToBeVisual: true, runScripts: "outside-only", virtualConsole: vc });
  const win = dom.window;
  win.__DDG_BE_VERSION__ = tag;
  win.__DDG_FE_CHAT_HASH__ = sha;
  const iframe = win.document.getElementById("jsa");
  const iframeDoc = iframe.contentDocument || iframe.contentWindow.document;
  if (!iframeDoc.head) iframeDoc.documentElement.insertBefore(iframeDoc.createElement("head"), iframeDoc.documentElement.firstChild);
  iframeDoc.head.innerHTML = JSA_CSP_META_HTML;
  if (!iframeDoc.body) iframeDoc.documentElement.appendChild(iframeDoc.createElement("body"));
  installLayoutShims(iframe.contentWindow);
  const startedAt = Date.now();
  const raw = await iframe.contentWindow.eval(code);
  const suite = String(raw?.meta?.challenge_id ?? "").slice(-5);
  console.log(`suite: ${suite}, raw client_hashes[1]: ${JSON.stringify(raw?.client_hashes?.[1] ?? "").slice(0, 60)}`);

  // 4. 后处理（stack 两帧伪装）
  const clientHashes = raw.client_hashes.map((s) => createHash("sha256").update(Buffer.from(String(s), "utf-8")).digest("base64"));
  const entryUrl = `${BASE}${entryPath ?? "/dist/duckai-dist/entry.duckai.965285ea097e2b920cc8.js"}`;
  const payload = {
    ...raw,
    client_hashes: clientHashes,
    meta: {
      ...(raw.meta ?? {}),
      origin: BASE,
      stack: `Error\nat l (${entryUrl}:2:2151366)\nat async ${entryUrl}:2:1869472`,
      duration: String(Date.now() - startedAt),
    },
  };
  const solved = Buffer.from(JSON.stringify(payload), "utf-8").toString("base64");
  dom.window.close();
  console.log(`solved: ${solved.length} chars, duration: ${payload.meta.duration}ms`);

  // 5. chat
  const body = JSON.stringify({
    model: "mistral-small-2603",
    messages: [{ role: "user", content: "Reply with exactly: pong" }],
    canUseTools: false, canUseWebSearch: false, canUseApproxLocation: null,
    canDelegateImageGeneration: null, canUploadFiles: false,
    replySuggestionsVersion: 1, canShowGreeting: false, reasoningEffort: "none",
  });
  const res = await fetch(`${BASE}/duckchat/v1/chat`, {
    method: "POST",
    headers: {
      "user-agent": UA, accept: "text/event-stream", "accept-language": "en-US,en;q=0.9",
      "content-type": "application/json", origin: BASE, referer: `${BASE}/`,
      "x-fe-version": version, "x-fe-signals": feSignals(),
      "x-vqd-hash-1": solved,
      "x-duckai-response-id": randomUUID(),
    },
    body, signal: AbortSignal.timeout(60000),
  });
  const text = (await res.text()).slice(0, 300).replace(/\s+/g, " ");
  console.log(`\n>>> CHAT HTTP ${res.status} | ${text}`);
  console.log(res.ok ? "\n*** SOLUTION B WORKS ***" : "\n*** still blocked ***");
  // 消费实验：同一 solved 值重发一次
  if (!res.ok && process.env.RETRY_SAME === "1") {
    const res2 = await fetch(`${BASE}/duckchat/v1/chat`, {
      method: "POST",
      headers: {
        "user-agent": UA, accept: "text/event-stream", "accept-language": "en-US,en;q=0.9",
        "content-type": "application/json", origin: BASE, referer: `${BASE}/`,
        "x-fe-version": version, "x-fe-signals": feSignals(),
        "x-vqd-hash-1": solved,
        "x-duckai-response-id": randomUUID(),
      },
      body, signal: AbortSignal.timeout(60000),
    });
    console.log(`RETRY same solved: ${res2.status} | ${(await res2.text()).slice(0, 200).replace(/\s+/g, " ")}`);
  }
}

main().catch((e) => { console.error("FATAL:", e.message); process.exit(1); });
