# Changelog

## 0.1.0 (2026-12-02)

- 首个发布：duck.ai 接入 magpie 供应商 `duckduckai`。
- 免登录匿名通道：6 个免费模型（GPT-6 Luna / GPT-5.4 mini / Claude Haiku 5.5 / Mistral Small 4 / gpt-oss 120B / Gemma 4 31B）。
- 可选订阅 token 登录（JWT + refresh cookie 自动续期），解锁 4 个付费模型，账号卡片显示官方额度窗口（6h/日/周/月）。
- x-vqd 挑战求解（移植 [duckai-cpa](https://github.com/LandmineHQ/duckai-cpa) ChallengeManager，MIT）+ python curl_cffi 子进程传输（Chrome TLS 指纹）——适配 duck.ai 2026-12 TLS 指纹风控。
- 流式 + 非流式、多轮历史裁剪、联网搜索透传、reasoning 透传、多账号（id#xxxxxx）。
