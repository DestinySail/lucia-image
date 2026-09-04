<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="Lucia Image：面向个人的 Cloudflare 图床，支持上传、AI 中文标签与图片分享">
</p>

<p align="center">
  <a href="https://lucia-image.pages.dev"><strong>在线体验</strong></a>
  &nbsp;·&nbsp;
  <a href="#本地运行">本地运行</a>
  &nbsp;·&nbsp;
  <a href="#部署到-cloudflare">部署到 Cloudflare</a>
</p>

Lucia Image 是一个为个人收藏设计的轻量图床。它把原图放进 Cloudflare R2，在浏览器生成轻量缩略图，再用 Workers AI 自动补充中文标签；你可以用瀑布流浏览、按文件名或标签搜索，并复制原图直链或图片页面地址。

演示站 [lucia-image.pages.dev](https://lucia-image.pages.dev) 仅供体验。Fork 后请使用**自己的** Cloudflare 账号、R2 bucket、Pages 项目与 `ADMIN_PASSWORD`，不要把 `remote = true` 指到他人的生产资源。

<p align="center">
  <a href="https://lucia-image.pages.dev">
    <img src="./screenshots/landing-v2.png" width="100%" alt="Lucia Image 线上首页：月夜插画与进入图库入口">
  </a>
</p>

## 它解决什么

- **把图片留在自己的存储里**：原图、缩略图和元数据都写入自己的 R2 bucket。
- **让收藏可以被找回**：上传后由 Workers AI 生成 3–5 个中文标签，支持按标签或文件名搜索。
- **浏览不必反复读取原图**：列表使用 720px JPEG 缩略图，详情与下载才访问原图。
- **保持管理入口克制**：密码登录后签发短期管理令牌；令牌保存在标签页级 `sessionStorage`（关闭标签页失效，刷新可恢复），**不**写入 `localStorage`。若页面存在 XSS，脚本可读到该令牌，因此不注入不可信 HTML/脚本。
- **覆盖常用图片来源**：支持本地文件与图片 URL；接受 AVIF、GIF、JPEG、PNG、WebP，单张不超过 25MB。
- **上传不被 AI 阻塞**：原图与缩略图写入 R2 后立即返回；Workers AI 标签在后台补齐，失败时图片仍可浏览（可用 backfill 兜底）。

## 从上传到分享

<p align="center">
  <img src="./assets/readme/workflow.svg" width="100%" alt="Lucia Image 从浏览器生成缩略图、经过 Pages Functions、Workers AI 和 R2，最终用于浏览与分享的流程">
</p>

前端负责尺寸读取、缩略图生成和上传进度；Pages Functions 负责认证、文件校验、AI 调用和 R2 元数据维护。图片列表由聚合索引分页读取，原图与缩略图接口使用 Cloudflare 边缘缓存。

## 本地运行

需要先安装 [Node.js](https://nodejs.org/) 与 [pnpm](https://pnpm.io/)。

1. 安装依赖：

```powershell
pnpm install
```

2. 复制 Wrangler 示例并填写自己的 R2 bucket（该文件被 `.gitignore`，不会提交）：

```powershell
copy wrangler.toml.example wrangler.toml
```

按需编辑 `wrangler.toml` 中的 `bucket_name`。默认不要打开 `remote = true`；只有在你明确要连接**自己的**远程 R2 / Workers AI 时再取消注释。

3. 若使用 `pnpm dev:pages`，在项目根目录创建不提交到 Git 的 `.dev.vars`：

```dotenv
ADMIN_PASSWORD=你的本地管理密码
```

4. 启动前端：

```powershell
pnpm dev
```

打开 `http://127.0.0.1:5173`。默认**不会**把 `/api` 代理到任何远程站点。

若需要在 Vite 热更新时对接已部署实例或本地 Pages，可复制 `.env.example` 为 `.env.local` 并设置：

```dotenv
# 代理到本地 Pages Functions
VITE_DEV_API_PROXY=http://127.0.0.1:8788
# 或代理到你自己部署的站点
# VITE_DEV_API_PROXY=https://your-project.pages.dev
```

如果正在修改 `functions/`，改用 Pages Functions 本地运行模式：

```powershell
pnpm dev:pages
```

然后打开 `http://127.0.0.1:8788`。

> 警告：切勿在 fork 后把 `remote = true` 指到别人的生产 bucket / 账号。演示站只供浏览体验，运维与数据请使用自有 Cloudflare 资源。

## 部署到 Cloudflare

这个项目使用三个 Cloudflare 能力：

| 能力 | 项目绑定 | 用途 |
| --- | --- | --- |
| Pages | 你的 Pages 项目名（示例：`lucia-image`） | 托管 Vue SPA 与 Pages Functions |
| R2 | `IMAGE_BUCKET` → 你的 bucket | 保存原图、缩略图、元数据与聚合索引 |
| Workers AI | `AI` | 调用视觉模型生成中文标签 |

首次部署前登录 Wrangler，并创建**自己的** R2 bucket 与 Pages 项目：

```powershell
pnpm dlx wrangler login
pnpm dlx wrangler r2 bucket create your-r2-bucket
pnpm dlx wrangler pages project create your-pages-project --production-branch main
```

随后在 Cloudflare Pages 项目的设置中完成：

1. 添加 R2 binding：`IMAGE_BUCKET` → 你的 bucket 名。
2. 添加 Workers AI binding：`AI`。
3. 添加加密环境变量：`ADMIN_PASSWORD`。
4. （可选）添加 `ADMIN_TOKEN_VERSION`：改此值可使全部已签发管理令牌立即失效，无需改密码（紧急吊销）。

确认本地 `wrangler.toml`（从 example 复制）中的 `bucket_name` 与 Pages 绑定一致后部署：

```powershell
pnpm deploy
```

部署脚本会先构建项目，再显式发布到 Pages 的 `main` 生产分支。Cloudflare 的免费额度和计费规则可能变化，实际使用前请以控制台显示为准。

<details>
<summary><strong>R2 尚未开通时</strong></summary>

如果创建 bucket 时出现 `Please enable R2 through the Cloudflare Dashboard [code: 10042]`：

1. 打开 Cloudflare Dashboard。
2. 进入 `Storage & databases` → `R2` → `Overview`。
3. 按页面提示开通 R2，再重新执行创建命令。

</details>

## 数据布局

```text
meta/_index.json          # 图片列表聚合索引
meta/{id}.json            # 单张图片元数据与 AI 标签
images/{id}/{name}        # 原图
thumbs/{id}/{id}.jpg      # 720px JPEG 缩略图
```

图片详情页使用 `/i/:id`，原图与缩略图分别由 `/api/raw/:id`、`/api/thumb/:id` 提供。

### 运维：重建聚合索引

列表依赖 `meta/_index.json`。若索引与单张 `meta/{id}.json` 不一致，可用一次性脚本从 R2 全量重建：

```powershell
$env:CF_API_TOKEN="..."
$env:CF_ACCOUNT_ID="..."
$env:CF_R2_BUCKET="your-r2-bucket"
node scripts/rebuild-r2-index.mjs
```

日常 backfill 会优先增量更新索引；仅在 patch 失败时才会删除索引并在下次 list 时重建。

## 技术栈

| 层 | 选择 |
| --- | --- |
| 前端 | Vue 3、Vue Router、Pinia、TypeScript、Vite 8 |
| UI | Tailwind CSS 4、shadcn-vue、Lucide、GSAP |
| 图片体验 | PhotoSwipe 5、Masonry Wall |
| 后端 | Cloudflare Pages Functions |
| 存储与 AI | Cloudflare R2、Workers AI |

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 启动 Vite；默认不代理 `/api`，可用 `VITE_DEV_API_PROXY` |
| `pnpm dev:pages` | 构建并启动本地 Pages Functions |
| `pnpm build` | 类型检查并构建到 `dist/` |
| `pnpm check` | 运行类型检查与项目自检 |
| `pnpm deploy` | 构建并部署到 Cloudflare Pages |

---

<p align="center">为自己的图片，留一块安静的云端空间。</p>
