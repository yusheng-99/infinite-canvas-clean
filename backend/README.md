# 画布内部后端

从 `chatgpt2api` 当前工作区复用的 Python 服务、GPT / Codex 账号池、协议与存储。
保留上游 AGPL-3.0 协议，见 `UPSTREAM-LICENSE`；来源：<https://github.com/basketikun/chatgpt2api>。

从仓库根目录运行 `python start.py`。运行时只使用当前仓库的 `data/backend/`，不读取来源项目。
只注册 `/api/internal/` 内部接口，不提供 `/v1`、第三方接入或用户密钥管理。
