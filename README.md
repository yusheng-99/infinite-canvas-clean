<p align="center">
  <img src="web/public/logo.svg" width="96" alt="infinite-canvas logo">
</p>

<h1 align="center">无限画布 (infinite-canvas)</h1>

<p align="center">
  <a href="https://linux.do/"><img src="https://img.shields.io/badge/Linux.do-Community-2b6de8?style=flat-square" alt="Linux.do"></a>
  <a href="VERSION"><img src="https://img.shields.io/badge/version-0.1.9-1f5ae0?style=flat-square" alt="Version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-f97316?style=flat-square" alt="License"></a>
  <a href="https://vite.dev/"><img src="https://img.shields.io/badge/Vite-7-646cff?style=flat-square&logo=vite&logoColor=white" alt="Vite"></a>
  <a href="https://reactrouter.com/"><img src="https://img.shields.io/badge/React_Router-7-ca4245?style=flat-square&logo=reactrouter&logoColor=white" alt="React Router"></a>
</p>

一个本地 AI 创作画布。可以通过 Adobe Firefly 生成图片，也可以使用自己的外部 API 渠道完成文本、图片和视频创作。

本项目基于 [basketikun/infinite-canvas](https://github.com/basketikun/infinite-canvas) 精简而来，内置生成后端复用 [chatgpt2api](https://github.com/basketikun/chatgpt2api) 的账号池和上游请求能力，仅供画布使用。

> [!CAUTION]
> 项目目前处于开发阶段，不保证历史数据兼容。各种数据库结构和存储格式都可能直接调整，欢迎关注后续更新，当前更适合个人/本地部署，不建议直接公网多人共用。
>
> 如果你需要稳定维护自己的分支，建议自行 fork 后独立开发。二次开发与 PR 请保留原作者信息和前端页面标识。

## 核心功能

- 无限画布：多画布项目，节点拖拽缩放、连线、框选、小地图、撤销重做、快捷键、导入导出含媒体的 ZIP。
- 三类节点：图片节点、文本节点、生成配置节点；生成配置节点可读取上游内容，批量出图或出文。
- AI 生成：内置 Adobe Firefly 网页生图；文本、蒙版编辑和视频生成使用外部 API 渠道。
- 图片处理：裁剪、多角度变换、替换、下载、生成失败重试，结果都能落回画布。
- 生成图库：汇总生图工作台记录和所有画布里的 AI 生成图片，可按来源筛选、搜索、连续预览，一键收藏到画廊。
- 我的素材 / 画廊：本地管理图片、视频和文本素材，随时插回画布或工作台。
- 提示词库：内置多个在线提示词源，可搜索、收藏、直接用到画布。
- [本地动作库](docs/content/docs/overview/quick-start.mdx#本地动作库)：选择视角、白模或深度图，插入画布或添加为生图参考；资源单独保存在本机，不随 Git 分发。
- WebDAV 同步：浏览器直连你自己的 WebDAV，用来跨设备备份画布和素材。

## 快速开始

需要 Python、[uv](https://docs.astral.sh/uv/) 和 Bun 或 Node.js。启动脚本会准备 Python 环境和前端依赖，本地启动不需要 Docker。

```bash
python start.py
```

Windows 也可双击 `start.bat`。打开原来使用的 `http://localhost:3000`；终端按 Ctrl+C，或另开终端运行 `python start.py --stop`（Windows 可双击 `stop.bat`），停止统一启动的服务。

在“配置与用户偏好 → 内置反代”选择 Adobe Firefly 生成方式。Windows 本机可用内置浏览器，登录后关窗即可后台生成；也可使用外部网页或凭据反代。详见[配置账号和模型](docs/content/docs/overview/quick-start.mdx)。

Docker 完整运行：

```bash
docker compose up -d --build
docker compose down
```

Docker 默认仅将 `127.0.0.1:3000` 映射到本机；工作区、结果、账号和配置持久化在 `data/backend/`。工作区读写依赖本机后端。

从旧项目一次性迁入（请先停止旧服务，且目标数据目录必须为空）：

```powershell
python scripts/import-legacy.py --from "C:\Users\Ethan\Desktop\chatgpt2api"
```

工具先将原配置、账号、任务和结果文件打包到 `data/migration-backups/`，再复制到 `data/backend/`，不会删除旧数据或覆盖非空目标。迁入后运行时不读取旧项目。更详细步骤见 [快速开始](docs/content/docs/overview/quick-start.mdx) 和 [Docker 部署](docs/content/docs/overview/docker.mdx)。

## 数据与安全

- 画布、素材、画廊、生成记录和媒体在本机 `data/backend/workspace/`。首次打开自动导入原画布与生成记录 JSON，保留源文件。详见[工作区存储](docs/content/docs/backend/backend-database.mdx)。
- Firefly 凭据和独立浏览器资料默认保存在 `data/backend/`，不要公开该目录或迁移备份。服务默认仅监听本机并检查请求来源；如需开放到其他设备，须在外层代理配置访问认证。
- 外部渠道 API Key 和偏好仍在浏览器，外部请求由浏览器直连。建议沿用原地址，完整备份前先停止服务，复制整个工作区目录。
- 后端任务保留原任务编号；暂停、超时或刷新后只续查已有任务。服务重启时如果没有上游编号，会保留未确认状态，避免自动重复提交。

## 技术栈

- 前端：Vite、React、React Router、TypeScript、Ant Design、Zustand、localforage。
- 内置后端：Python、FastAPI，提供 Firefly 账号池和图片任务管理。
- 部署：Docker Compose 管理页面和后端，默认本地访问。

## New API 自动配置

如果使用 New API，可参考上游在线体验 [canvas.best](https://canvas.best/) 的自动配置格式，在 `系统设置 -> 聊天方式 -> 添加聊天设置` 中填入：

```text
https://canvas.best?apiKey={key}&baseUrl={address}
```

跳转后会自动打开配置弹窗并填入 API Key 和 Base URL。
如果自己部署了，可以把 `https://canvas.best` 替换成你部署的地址。

## 效果展示

<table width="100%">
  <tr>
    <td width="50%"><img src="https://i.ibb.co/TDFvGWDT/image.png" alt="image" border="0"></td>
    <td width="50%"><img src="https://i.ibb.co/zVwJq3YS/image.png" alt="image" border="0"></td>
  </tr>
  <tr>
    <td width="50%"><img src="https://i.ibb.co/PvY3qhhK/image.png" alt="image" border="0"></td>
    <td width="50%"><img src="https://i.ibb.co/7D04LwN/image.png" alt="image" border="0"></td>
  </tr>
  <tr>
    <td width="50%"><img src="https://i.ibb.co/bj30FtS5/5.png" alt="5" border="0"></td>
    <td width="50%"><img src="https://i.ibb.co/hxRvjw51/image.png" alt="image" border="0"></td>
  </tr>
  <tr>
    <td width="50%"><img src="https://i.ibb.co/jkWsF8q1/image.png" alt="image" border="0"></td>
    <td width="50%"><img src="https://i.ibb.co/XrnfXHx7/image.png" alt="image" border="0"></td>
  </tr>
</table>

## 上游项目

- 原项目：[basketikun/infinite-canvas](https://github.com/basketikun/infinite-canvas)
- 本仓库是个人精简分支，保留原作者信息和 AGPL-3.0 协议。

## 开源协议

本项目使用 GNU Affero General Public License v3.0，见 [LICENSE](LICENSE)。

## Star History

<a href="https://www.star-history.com/?repos=yusheng-99%2Finfinite-canvas-clean&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=yusheng-99/infinite-canvas-clean&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=yusheng-99/infinite-canvas-clean&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=yusheng-99/infinite-canvas-clean&type=date&legend=top-left" />
 </picture>
</a>
