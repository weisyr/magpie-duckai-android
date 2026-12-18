// 探针 10：双求解器同挑战对照 —— 同一挑战分别喂给我们的实现和 duckai-cpa 原版，diff raw 指纹
import { JSDOM, VirtualConsole } from "jsdom";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { ProxyAgent, setGlobalDispatcher } from "undici";

setGlobalDispatcher(new ProxyAgent(process.env.HTTPS_PROXY || "http://127.0.0.1:7897"));
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const BASE = "https://duck.ai";

// 取一个挑战
const home = await fetch(`${BASE}/`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(20000) });
const html = await home.text();
const tag = html.match(/data-version-tag=["']([^"']+)["']/)?.[1];
const sha = html.match(/data-version-sha=["']([^"']+)["']/)?.[1];
const st = await fetch(`${BASE}/duckchat/v1/status`, {
  headers: { "user-agent": UA, accept: "application/json", "accept-language": "en-US,en;q=0.9", origin: BASE, referer: `${BASE}/`, "x-vqd-accept": "1", "x-vqd-hash-1": "initial", "x-fe-version": `${tag}-${sha}` },
  signal: AbortSignal.timeout(20000),
});
const challenge = st.headers.get("x-vqd-hash-1");
console.log(`challenge: ${challenge.length} chars`);

// ---- 我们的求解 ----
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
async function solveOurs() {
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
  return { suite: String(raw?.meta?.challenge_id||"").slice(-5), raw: raw.client_hashes.map(String) };
}

// ---- 原版求解（duckai-cpa ChallengeManager，但绕过 acquire 直接喂同一挑战）----
async function solveTheirs() {
  const { createRequire } = await import("node:module");
  const req = createRequire("C:/Users/Robin/AppData/Local/Temp/duckai-cpa-ref/package.json");
  // 直接复制原版 _solveLocked 逻辑：用它的 realm 构造 + eval
  const { JSDOM: J2 } = { JSDOM: req("jsdom") };
  // 简化：借用我们下载的原版 challenge.js 的 _createChallengeRealm + _evaluateChallenge
  const mod = await import("file:///C:/Users/Robin/AppData/Local/Temp/duckai-cpa-ref/src/duck/challenge.js");
  const mgr = new mod.ChallengeManager({ baseUrl: BASE, userAgent: UA, logger: { debug: () => {}, warn: () => {} } });
  await mgr.ensureVersion?.() ?? mgr._ensureVersionLocked();
  // 私有方法：直接调用
  const code = Buffer.from(challenge, "base64").toString("utf-8");
  const vc = new (req("jsdom").VirtualConsole)();
  const dom = mgr._createChallengeRealm(vc);
  const raw = await mgr._evaluateChallenge(dom, code);
  try { dom.window.close(); } catch {}
  return { suite: String(raw?.meta?.challenge_id||"").slice(-5), raw: raw.client_hashes.map(String) };
}

const ours = await solveOurs();
const theirs = await solveTheirs();
console.log("OURS   suite:", ours.suite, "raw:", JSON.stringify(ours.raw));
console.log("THEIRS suite:", theirs.suite, "raw:", JSON.stringify(theirs.raw));
const diff = ours.raw.map((v, i) => ({ i, ours: v, theirs: theirs.raw[i], same: v === theirs.raw[i] })).filter((d) => !d.same);
console.log(diff.length === 0 ? "*** IDENTICAL FINGERPRINTS ***" : "DIFFS:", JSON.stringify(diff, null, 1));
