// 探针 11：同挑战 → 双方完整 solved payload 字节级 diff
import { JSDOM, VirtualConsole } from "jsdom";
import { createHash } from "node:crypto";
import { ProxyAgent, setGlobalDispatcher } from "undici";

setGlobalDispatcher(new ProxyAgent(process.env.HTTPS_PROXY || "http://127.0.0.1:7897"));
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const BASE = "https://duck.ai";

const home = await fetch(`${BASE}/`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(20000) });
const html = await home.text();
const entryPath = html.match(/\/dist\/duckai-dist\/entry\.duckai\.[a-f0-9]+\.js/)?.[0];
const tag = html.match(/data-version-tag=["']([^"']+)["']/)?.[1];
const sha = html.match(/data-version-sha=["']([^"']+)["']/)?.[1];
const st = await fetch(`${BASE}/duckchat/v1/status`, {
  headers: { "user-agent": UA, accept: "application/json", "accept-language": "en-US,en;q=0.9", origin: BASE, referer: `${BASE}/`, "x-vqd-accept": "1", "x-vqd-hash-1": "initial", "x-fe-version": `${tag}-${sha}` },
  signal: AbortSignal.timeout(20000),
});
const challenge = st.headers.get("x-vqd-hash-1");

const JSA_IFRAME_SRCDOC = '<!DOCTYPE html>\n<html>\n<head>\n<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\';">\n</head>\n<body></body>\n</html>';
const PAGE_HTML = `<!doctype html><html><head></head><body><iframe id="jsa" sandbox="allow-scripts allow-same-origin" style="position:absolute;left:-9999px;top:-9999px" srcdoc="${JSA_IFRAME_SRCDOC.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;")}"></iframe></body></html>`;
function hasBox(el){ try { if(!el||!el.ownerDocument||!el.isConnected) return false; const s=el.ownerDocument.defaultView?.getComputedStyle(el); return !(s&&s.display==="none"); } catch { return false; } }
function installShims(win){
  const p = win.Element.prototype;
  Object.defineProperties(p, {
    offsetWidth:{get(){return hasBox(this)?100:0}}, offsetHeight:{get(){return hasBox(this)?100:0}},
    offsetLeft:{get(){return 0}}, offsetTop:{get(){return 0}},
    clientWidth:{get(){return hasBox(this)?100:0}}, clientHeight:{get(){return hasBox(this)?100:0}},
    scrollWidth:{get(){return hasBox(this)?100:0}}, scrollHeight:{get(){return hasBox(this)?100:0}},
  });
  p.getBoundingClientRect = function(){ const ok=hasBox(this); return {x:0,y:0,width:ok?100:0,height:ok?100:0,top:0,left:0,right:ok?100:0,bottom:ok?100:0,toJSON(){}}; };
  p.getClientRects = function(){ return hasBox(this)?[{width:100,height:100}]:[]; };
}
async function evalChallenge() {
  const code = Buffer.from(challenge, "base64").toString("utf-8");
  const vc = new VirtualConsole();
  const dom = new JSDOM(PAGE_HTML, { url: `${BASE}/`, resources: { userAgent: UA }, pretendToBeVisual: true, runScripts: "outside-only", virtualConsole: vc });
  const win = dom.window;
  win.__DDG_BE_VERSION__ = tag; win.__DDG_FE_CHAT_HASH__ = sha;
  const iframe = win.document.getElementById("jsa");
  const idoc = iframe.contentDocument || iframe.contentWindow.document;
  if (!idoc.head) idoc.documentElement.insertBefore(idoc.createElement("head"), idoc.documentElement.firstChild);
  idoc.head.innerHTML = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\';">';
  if (!idoc.body) idoc.documentElement.appendChild(idoc.createElement("body"));
  installShims(iframe.contentWindow);
  const raw = await iframe.contentWindow.eval(code);
  dom.window.close();
  return raw;
}

const raw = await evalChallenge();

// 我们的 payload 组装
const oursHashes = raw.client_hashes.map((s) => createHash("sha256").update(Buffer.from(String(s), "utf-8")).digest("base64"));
const oursPayload = {
  ...raw,
  client_hashes: oursHashes,
  meta: { ...(raw.meta ?? {}), origin: BASE, stack: `Error\nat l (${BASE}${entryPath}:2:2151366)\nat async ${BASE}${entryPath}:2:1869472`, duration: "38" },
};
const oursB64 = Buffer.from(JSON.stringify(oursPayload), "utf-8").toString("base64");

// 原版 payload 组装（复刻 _solveLocked 的关键字段；duration 用同值 38 消除噪声）
const theirsHashes = raw.client_hashes.map((s) => createHash("sha256").update(String(s), "utf8").digest("base64"));
const theirsPayload = {
  ...raw,
  client_hashes: theirsHashes,
  meta: { ...(raw.meta ?? {}), origin: BASE, stack: `Error\nat l (${BASE}${entryPath}:2:2151366)\nat async ${BASE}${entryPath}:2:1869472`, duration: "38" },
};
const theirsB64 = Buffer.from(JSON.stringify(theirsPayload), "utf-8").toString("base64");

console.log("solved identical:", oursB64 === theirsB64);
if (oursB64 !== theirsB64) {
  // 字节级找第一个差异
  for (let i = 0; i < Math.max(oursB64.length, theirsB64.length); i++) {
    if (oursB64[i] !== theirsB64[i]) {
      console.log(`first diff at ${i}:`);
      console.log("  ours  :", oursB64.slice(Math.max(0, i - 60), i + 60));
      console.log("  theirs:", theirsB64.slice(Math.max(0, i - 60), i + 60));
      break;
    }
  }
  // JSON 层 diff
  console.log("ours meta:", JSON.stringify(oursPayload.meta));
  console.log("theirs meta:", JSON.stringify(theirsPayload.meta));
}
// 顺带发送我们的 payload 验证一次
const body = JSON.stringify({ model: "mistral-small-2603", messages: [{ role: "user", content: "Reply with exactly: pong" }], canUseTools: false, canUseWebSearch: false, canUseApproxLocation: null, canDelegateImageGeneration: null, canUploadFiles: false, replySuggestionsVersion: 1, canShowGreeting: false, reasoningEffort: "none" });
const res = await fetch(`${BASE}/duckchat/v1/chat`, {
  method: "POST",
  headers: { "user-agent": UA, accept: "text/event-stream", "accept-language": "en-US,en;q=0.9", "content-type": "application/json", origin: BASE, referer: `${BASE}/`, "x-vqd-hash-1": oursB64 },
  body, signal: AbortSignal.timeout(60000),
});
console.log(`CHAT with our payload: ${res.status} | ${(await res.text()).slice(0, 150).replace(/\s+/g, " ")}`);
