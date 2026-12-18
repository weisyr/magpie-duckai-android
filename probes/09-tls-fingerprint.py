# 探针 9：TLS 指纹验证 —— curl_cffi(Chrome 指纹) + jsdom 挑战求解
# 假设：上游 12 月升级了 TLS 指纹检测（Node 的 TLS ClientHello 特征被识破 → 418 d0d7）。
# 对照组：Node fetch（418） vs curl_cffi chrome136（期望 200）。
# 若 curl_cffi 200 → TLS 指纹是最后一层判定。
import json, base64, hashlib, re, random
from curl_cffi import requests as creq
import subprocess, sys

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"
BASE = "https://duck.ai"
PROXY = "http://127.0.0.1:7897"

# 1. 首页取版本 + entry
r = creq.get(f"{BASE}/", headers={"user-agent": UA, "accept-language": "en-US,en;q=0.9"}, proxy=PROXY, impersonate="chrome136", timeout=20)
html = r.text
entry = re.search(r"/dist/duckai-dist/entry\.duckai\.[a-f0-9]+\.js", html).group(0)
tag = re.search(r'data-version-tag=["\']([^"\']+)["\']', html).group(1)
sha = re.search(r'data-version-sha=["\']([^"\']+)["\']', html).group(1)
version = f"{tag}-{sha}"
print(f"entry: {entry}, version ok")

# 2. /status 取挑战
r = creq.get(f"{BASE}/duckchat/v1/status",
    headers={"user-agent": UA, "accept": "application/json", "accept-language": "en-US,en;q=0.9",
             "origin": BASE, "referer": f"{BASE}/", "x-vqd-accept": "1", "x-vqd-hash-1": "initial",
             "x-fe-version": version},
    proxy=PROXY, impersonate="chrome136", timeout=20)
challenge = r.headers.get("x-vqd-hash-1")
print(f"status: {r.status_code}, challenge: {len(challenge) if challenge else 0}")

# 3. 用 node 子进程求解挑战（jsdom 已装好）
import tempfile, os
solver_js = r'''
const { JSDOM } = require("jsdom");
const { createHash } = require("crypto");
const challengeB64 = process.argv[2];
const tag = process.argv[3], sha = process.argv[4], entryPath = process.argv[5];
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const BASE = "https://duck.ai";
const JSA_IFRAME_SRCDOC = '<!DOCTYPE html>\n<html>\n<head>\n<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\';">\n</head>\n<body></body>\n</html>';
const PAGE_HTML = `<!doctype html><html><head></head><body><iframe id="jsa" sandbox="allow-scripts allow-same-origin" style="position:absolute;left:-9999px;top:-9999px" srcdoc="${JSA_IFRAME_SRCDOC.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;")}"></iframe></body></html>`;
function hasBox(el){ try { if(!el||!el.ownerDocument||!el.isConnected) return false; const s=el.ownerDocument.defaultView?.getComputedStyle(el); return !(s&&s.display==="none"); } catch { return false; } }
function installShims(win){
  if(!win||!win.Element) return;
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
(async () => {
  const code = Buffer.from(challengeB64, "base64").toString("utf-8");
  const dom = new JSDOM(PAGE_HTML, { url: BASE + "/", resources: { userAgent: UA }, pretendToBeVisual: true, runScripts: "outside-only" });
  const win = dom.window;
  win.__DDG_BE_VERSION__ = tag; win.__DDG_FE_CHAT_HASH__ = sha;
  const iframe = win.document.getElementById("jsa");
  const idoc = iframe.contentDocument || iframe.contentWindow.document;
  if (!idoc.head) idoc.documentElement.insertBefore(idoc.createElement("head"), idoc.documentElement.firstChild);
  idoc.head.innerHTML = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\';">';
  if (!idoc.body) idoc.documentElement.appendChild(idoc.createElement("body"));
  installShims(iframe.contentWindow);
  const t0 = Date.now();
  const raw = await iframe.contentWindow.eval(code);
  const clientHashes = raw.client_hashes.map(s => createHash("sha256").update(Buffer.from(String(s), "utf-8")).digest("base64"));
  const entryUrl = BASE + entryPath;
  const payload = { ...raw, client_hashes: clientHashes,
    meta: { ...(raw.meta||{}), origin: BASE, stack: `Error\nat l (${entryUrl}:2:2151366)\nat async ${entryUrl}:2:1869472`, duration: String(Date.now()-t0) } };
  console.log(JSON.stringify({ suite: String(raw?.meta?.challenge_id||"").slice(-5), raw1: String(raw?.client_hashes?.[1]||""), solved: Buffer.from(JSON.stringify(payload), "utf-8").toString("base64") }));
  dom.window.close();
})().catch(e => { console.error("SOLVE_FAIL:", e.message); process.exit(1); });
'''
with tempfile.NamedTemporaryFile("w", suffix=".cjs", delete=False, dir=os.path.dirname(os.path.abspath(__file__)), encoding="utf-8") as f:
    f.write(solver_js)
    solver_path = f.name

out = subprocess.run(["node", solver_path, challenge, tag, sha, entry], capture_output=True, text=True, cwd=os.path.dirname(os.path.abspath(__file__)), timeout=30)
os.unlink(solver_path)
if out.returncode != 0:
    print("SOLVE FAIL:", out.stderr[:300]); sys.exit(1)
solved_data = json.loads(out.stdout)
import base64 as b64mod
decoded = json.loads(b64mod.b64decode(solved_data['solved']))
print('payload keys:', sorted(decoded.keys()))
print('SOLVED_PAYLOAD_FOR_DIFF:', solved_data['solved'][:80])
print('meta keys:', sorted(decoded['meta'].keys()))
print('n_client_hashes:', len(decoded['client_hashes']), 'n_server_hashes:', len(decoded['server_hashes']))
print('signals:', decoded.get('signals'))
print(f"suite: {solved_data['suite']}, raw1: {solved_data['raw1']}, solved: {len(solved_data['solved'])}")

# 4. chat（curl_cffi Chrome 指纹）
body = {"model": "mistral-small-2603",
        "messages": [{"role": "user", "content": "Reply with exactly: pong"}],
        "canUseTools": False, "canUseWebSearch": False, "canUseApproxLocation": None,
        "canDelegateImageGeneration": None, "canUploadFiles": False,
        "replySuggestionsVersion": 1, "canShowGreeting": False, "reasoningEffort": "none"}
r = creq.post(f"{BASE}/duckchat/v1/chat",
    headers={"user-agent": UA, "accept": "text/event-stream", "accept-language": "en-US,en;q=0.9",
             "origin": BASE, "referer": f"{BASE}/", "x-fe-version": version,
             "x-vqd-hash-1": solved_data["solved"]},
    json=body, proxy=PROXY, impersonate="chrome136", timeout=60)
print(f"\n>>> CHAT (curl_cffi chrome136): {r.status_code}")
print(r.text[:300].replace("\n", " "))
print("\n*** TLS FINGERPRINT CONFIRMED AS ROOT CAUSE ***" if r.ok else "\n*** not TLS either — rethink ***")
