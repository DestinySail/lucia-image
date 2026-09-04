<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="Lucia Image — Your images, your cloud">
</p>

<h3 align="center">自己的图片，自己的云端。</h3>

<p align="center">
  基于 Vue 3 与 Cloudflare 构建的个人图床：R2 存储、边缘访问、AI 中文标签。
</p>

<p align="center">
  <a href="https://lucia-image.pages.dev"><strong>在线体验</strong></a>
  &nbsp;·&nbsp;
  <a href="#快速开始">快速开始</a>
  &nbsp;·&nbsp;
  <a href="#部署到-cloudflare">部署</a>
  &nbsp;·&nbsp;
  <a href="#架构与数据流">架构</a>
</p>

Lucia Image 是一个面向个人收藏的轻量图片库。原图、缩略图和元数据都保存在你自己的 Cloudflare R2；浏览器生成轻量缩略图，Workers AI 在后台补充中文标签，Pages Functions 负责认证、校验和分享。

> 演示站仅供体验。Fork 后请使用自己的 Cloudflare 账号、R2 bucket、Pages 项目和 `ADMIN_PASSWORD`，不要把 `remote = true` 指向他人的生产资源。

<p align="center">
  <a href="https://lucia-image.pages.dev">
    <img src="./screenshots/landing-v2.png" width="100%" alt="Lucia Image 月夜主题首页与进入图库入口">
  </a>
</p>

## 为什么是 Lucia Image

| 目标 | 实现 |
| --- | --- |
| 数据归自己 | 原图、缩略图与元数据写入自己的 R2 bucket |
| 收藏找得到 | Workers AI 自动生成 3–5 个中文标签，支持文件名与标签搜索 |
| 浏览更轻快 | 列表使用 720px JPEG 缩略图，详情与下载才读取原图 |
| 分享可控制 | 支持公开、私密和可撤销的 unlisted 分享链接 |

## 核心能力

- 本地文件与图片 URL 上传，支持 AVIF、GIF、JPEG、PNG、WebP，单张不超过 25MB。
- 瀑布流、灯箱预览、标签/文件名搜索，以及原图和图片页面链接复制。
- AI 标签异步生成，不阻塞上传；失败时图片仍可浏览，并可通过 backfill 补齐。
- 管理密码换取短期令牌；令牌保存在标签页级 `sessionStorage`，关闭标签页后失效。
- 聚合索引分页读取，原图和缩略图接口使用 Cloudflare 边缘缓存。
- 上传批次、合集、图片可见性和分享令牌均有对应的自动化检查。

## 架构与数据流

<p align="center">
  <img src="./assets/readme/workflow.svg" width="100%" alt="Lucia Image 从浏览器缩略图、Pages Functions、Workers AI 到 R2 与分享的五步流程">
</p>

浏览器负责尺寸读取、缩略图生成和上传进度；Pages Functions 负责认证、文件校验、AI 调用和 R2 元数据维护。源代码与配置是行为事实来源，详细访问和数据契约见 [`.trellis/spec/frontend`](./.trellis/spec/frontend/index.md)。

## 快速开始

需要先安装 [Node.js](https://nodejs.org/) 与 [pnpm](https://pnpm.io/)。

```powershell
pnpm install
copy wrangler.toml.example wrangler.toml
pnpm dev
```

打开 `http://127.0.0.1:5173`。默认不会把 `/api` 代理到任何远程站点。

### 本地 Pages Functions

在项目根目录创建不会提交到 Git 的 `.dev.vars`：

```dotenv
ADMIN_PASSWORD=你的本地管理密码
```

从 `wrangler.toml.example` 复制出的 `wrangler.toml` 同样不会提交。填写自己的 `bucket_name`；只有在明确连接自己的远程 R2 / Workers AI 时才启用 `remote = true`。

```powershell
pnpm dev:pages
```

打开 `http://127.0.0.1:8788`。

### Vite 对接 API

需要热更新并连接本地 Pages 或自己的部署实例时，复制 `.env.example` 为 `.env.local`：

```dotenv
VITE_DEV_API_PROXY=http://127.0.0.1:8788
# VITE_DEV_API_PROXY=https://your-project.pages.dev
```

## 部署到 Cloudflare

| Cloudflare 能力 | 绑定 | 用途 |
| --- | --- | --- |
| Pages | 你的 Pages 项目 | Vue SPA 与 Pages Functions |
| R2 | `IMAGE_BUCKET` | 原图、缩略图、元数据与聚合索引 |
| Workers AI | `AI` | 视觉模型生成中文标签 |

首次部署前：

```powershell
pnpm dlx wrangler login
pnpm dlx wrangler r2 bucket create your-r2-bucket
pnpm dlx wrangler pages project create your-pages-project --production-branch main
```

然后在 Cloudflare Pages 项目设置中添加：

1. R2 binding：`IMAGE_BUCKET` → 你的 bucket。
2. Workers AI binding：`AI`。
3. 加密环境变量：`ADMIN_PASSWORD`。
4. 可选变量：`ADMIN_TOKEN_VERSION`，修改它可立即使已签发的管理令牌失效。

确认本地 `wrangler.toml` 的 bucket 与 Pages 绑定一致后：

```powershell
pnpm deploy
```

部署脚本会先构建，再发布到 Pages 的 `main` 生产分支。若 R2 返回 `Please enable R2 through the Cloudflare Dashboard [code: 10042]`，请先在 Cloudflare Dashboard 的 `Storage & databases` → `R2` 中开通服务。

## 数据布局

```text
meta/_index.json          # 图片列表聚合索引
meta/{id}.json            # 单张图片元数据与 AI 标签
images/{id}/{name}        # 原图
thumbs/{id}/{id}.jpg      # 720px JPEG 缩略图
```

图片详情页使用 `/i/:id`；原图与缩略图分别由 `/api/raw/:id`、`/api/thumb/:id` 提供。

### 重建聚合索引

当 `meta/_index.json` 与单张元数据不一致时：

```powershell
$env:CF_API_TOKEN="..."
$env:CF_ACCOUNT_ID="..."
$env:CF_R2_BUCKET="your-r2-bucket"
node scripts/rebuild-r2-index.mjs
```

## 技术栈

`Vue 3` · `TypeScript` · `Vite 8` · `Pinia` · `Tailwind CSS 4` · `PhotoSwipe 5` · `Cloudflare Pages Functions` · `R2` · `Workers AI`

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 启动 Vite；可用 `VITE_DEV_API_PROXY` 对接 API |
| `pnpm dev:pages` | 构建并启动本地 Pages Functions |
| `pnpm test` | 运行 Node 测试 |
| `pnpm build` | 类型检查并构建到 `dist/` |
| `pnpm check` | 运行测试、类型检查与项目自检 |
| `pnpm deploy` | 构建并部署到 Cloudflare Pages |

## 协作

项目保留完整 Trellis 协作上下文。开始贡献前请阅读 [`AGENTS.md`](./AGENTS.md) 与 [`.trellis/spec/frontend`](./.trellis/spec/frontend/index.md)，修改行为时以源码、测试和可执行配置为准。

---

<p align="center">为自己的图片，留一块安静的云端空间。</p>
