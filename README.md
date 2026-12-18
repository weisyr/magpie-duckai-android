# magpie-duckai-android

把 [Duck.ai](https://duck.ai) 接进 [magpie](https://usemagpie.ai) 的 provider 插件 —— **Android 版**。

基于上游 [aqiu817/magpie-duckai](https://github.com/aqiu817/magpie-duckai)，针对 Android 手机做了三件事：

1. **不需要 python / curl_cffi**。上游把 chat 传输交给 `python + curl_cffi`（impersonate=chrome136），
   但 Android 是 bionic，PyPI 只有 glibc 轮子、Termux 也没有 curl_cffi。
   这里改成自带一个纯 Go（`bogdanfinn/tls-client`）、`CGO_ENABLED=0` 的静态传输器，
   做同样的 Chrome TLS/H2 指纹，协议与原 `bin/transport.py` 完全一致。
2. **修掉 worker 并发串位**。worker 是单条 stdin/stdout 管道，上游插件却并发 fetch
   （models + status 同时发），两条响应互相错位，challenge 解析崩溃 → 503。
   现在加了串行队列，并且读完响应体（`__END__`）才放行下一条。
3. **每请求独立 session**。curl_cffi 那条路复用连接/cookie 连发几次后，上游会降级：
   `/status` 返回 200 但不带 `x-vqd-hash-1`。现在每个请求独立 session。

另外补上 `cffiFetch` 丢失的 `method` 透传（之前所有 GET 都变成 POST，`/status` 直接 404）。

## 安装

```bash
magpie plugin add github:weisyr/magpie-duckai-android
```

装完**重启 magpie 网关**（插件代码在网关启动时读进内存），然后选 `duckduckai/*` 模型。

## 目录

```
index.mjs                            插件入口（入口处装 cffi fetch 覆盖）
src/cffi-transport.mjs               传输层：Go 优先 / 串行队列 / method 透传
src/upstream.mjs                     默认 fetchImpl 走 cffi
src/challenge.mjs                    x-vqd-hash-1 挑战链（jsdom 求解）
bin/duckai-transport-android-arm64   Go 传输器（aarch64 静态，12.5MB）
bin/transport.py                     python 兜底（桌面环境用）
```

## 自检

```bash
node --check src/cffi-transport.mjs
```

传输器是静态 ELF，aarch64；本机 linux-arm64 也能直接跑（Go 静态二进制共用系统调用 ABI）。

## 许可

上游 Apache-2.0；挑战求解器移植自 duckai-cpa（MIT），见 `LICENSES/`。
