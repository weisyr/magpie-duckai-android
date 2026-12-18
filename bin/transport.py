#!/usr/bin/env python3
# magpie-duckai transport worker (python + curl_cffi)
# 2026-12-02 风控实锤：duck.ai chat 端点校验 TLS/H2 指纹，Bun/Node fetch 一律 418，
# 只有 Chrome 型指纹（curl_cffi impersonate）稳定 200。插件进程（Bun）负责挑战求解，
# HTTP 传输交给本子进程。协议（与 src/cffi-transport.mjs 配对）：
#   stdin  每行一个 JSON {id, url, headers, body, timeout?, impersonate?, proxy?}
#   stdout 每个请求三段：① 首行 JSON 元数据 {id, status, contentType, headers}
#                      ② 原始响应字节流（逐块透传，无缓冲）
#                      ③ 终止标记行 __END_<id>__（供 JS 关闭 ReadableStream）
#          请求失败时输出单行 {id, error}。
# 依赖：pip install curl_cffi
import sys
import json
from curl_cffi import requests as creq

END_FMT = "__END_{0}__"


def write_bytes(data):
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception as e:
            write_bytes((json.dumps({"id": None, "error": f"bad request json: {e}"}) + "\n").encode("utf-8"))
            continue
        rid = req.get("id")
        try:
            method = str(req.get("method", "POST")).upper()
            kwargs = {
                "headers": req.get("headers", {}),
                "impersonate": req.get("impersonate", "chrome136"),
                "timeout": req.get("timeout", 300),
                "stream": True,
            }
            proxy = req.get("proxy")
            if not proxy:
                # 宿主（magpie 壳）会塞 HTTP(S)_PROXY 指向它的本地 CONNECT 代理，
                # 由 Java 层走 netd 解析域名——Android 上没有 /etc/resolv.conf，
                # 不走代理就只能去连 ::1:53，必然 DNS 失败。
                import os as _os
                proxy = _os.environ.get("HTTPS_PROXY") or _os.environ.get("https_proxy") \
                     or _os.environ.get("HTTP_PROXY") or _os.environ.get("http_proxy")
            if proxy:
                kwargs["proxy"] = proxy
            # 每请求独立 session：复用连接/cookie 会让上游降级 challenge
            with creq.Session() as sess:
                if method == "GET":
                    r = sess.get(req["url"], **kwargs)
                elif method == "HEAD":
                    r = sess.head(req["url"], **kwargs)
                elif method == "POST":
                    r = sess.post(req["url"], data=req.get("body", ""), **kwargs)
                else:
                    r = sess.request(method, req["url"], data=req.get("body", ""), **kwargs)
            meta = json.dumps(
                {
                    "id": rid,
                    "status": r.status_code,
                    "contentType": r.headers.get("content-type", ""),
                    "headers": dict(r.headers),
                }
            )
            write_bytes((meta + "\n").encode("utf-8"))
            for chunk in r.iter_content(chunk_size=1024):
                if chunk:
                    write_bytes(chunk)
            write_bytes(("\n" + END_FMT.format(rid) + "\n").encode("utf-8"))
        except Exception as e:
            write_bytes((json.dumps({"id": rid, "error": str(e)[:500]}) + "\n").encode("utf-8"))


if __name__ == "__main__":
    main()
