<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="Lucia Image — Your images, your cloud">
</p>

<h3 align="center">自己的图片，自己的云端。</h3>

<p align="center">
  基于 Vue 3 与 Cloudflare 构建的个人图床：R2 存储、边缘访问、AI 中文标签。
</p>

<p align="center">
  <a href="https://bonvoyage.dpdns.org"><strong>在线体验</strong></a>
  &nbsp;·&nbsp;
  <a href="#快速开始">快速开始</a>
  &nbsp;·&nbsp;
  <a href="#部署到-cloudflare">部署</a>
  &nbsp;·&nbsp;
  <a href="#可观测">可观测</a>
  &nbsp;·&nbsp;
  <a href="#架构与数据流">架构</a>
</p>

Lucia Image 是一个面向个人收藏的轻量图片库。原图、缩略图和元数据都保存在你自己的 Cloudflare R2；浏览器生成轻量缩略图，Workers AI 在后台补充中文标签，Pages Functions 负责认证、校验和分享。

> 演示站仅供体验。Fork 后请使用自己的 Cloudflare 账号、R2 bucket、Pages 项目和 `ADMIN_PASSWORD`，不要把 `remote = true` 指向他人的生产资源。

<p align="center">
  <a href="https://bonvoyage.dpdns.org">
    <img src="./screenshots/landing-v2.png" width="100%" alt="Lucia Image 月夜主题首页与进入图库入口">
  </a>
</p>

## 为什么是 Lucia Image

| 目标 | 实现 |
| --- | --- |
| 数据归自己 | 原图、缩略图与元数据写入自己的 R2 bucket |
| 收藏找得到 | Workers AI 自动生成 3–5 个中文标签（最多 8 个），支持文件名与标签搜索 |
| 浏览更轻快 | 列表使用 720px 缩略图（优先 WebP，回退白底 JPEG），灯箱加载 1600px 大图档，下载才读取原图 |
| 分享可控制 | 支持公开、私密和可撤销的 unlisted 分享链接 |

## 核心能力

- 本地文件与图片 URL 上传，支持 AVIF、GIF、JPEG、PNG、WebP，单张不超过 25MB。
- 瀑布流、灯箱预览、标签/文件名搜索，以及原图和图片页面链接复制。
- AI 标签异步生成，不阻塞上传；失败时图片仍可浏览，并可通过 backfill 补齐。
- 管理密码换取短期令牌；令牌保存在标签页级 `sessionStorage`，关闭标签页后失效。
- 聚合索引分页读取，原图和缩略图接口使用 Cloudflare 边缘缓存。
- 首屏按需加载：路由懒加载、第三方库分包、`gsap` 只在真的要跑动画时动态载入；落地页与画廊背景图按浏览器能力取 AVIF / WebP（回退降采样 JPEG）。
- 结构化日志与 admin-only 健康检查，可在 `wrangler tail` 里按事件名定位问题（见[可观测](#可观测)）。
- 上传批次、合集、图片可见性与分享令牌的关键约束由测试覆盖：`pnpm test`（`node:test`，跑 `functions/**/*.test.js` 与 `src/**/*.test.ts`）负责行为，`scripts/self-check.js` 负责静态断言。注意 self-check 是字符串级检查，只能防止文档与结构被无意删改，**不能替代行为测试**。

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
4. 可选变量：`ADMIN_TOKEN_SECRET`（推荐，独立于登录密码签发管理令牌，防止令牌泄漏后离线爆破密码）与 `ADMIN_TOKEN_VERSION`（修改它可立即使已签发的管理令牌失效）。

确认本地 `wrangler.toml` 的 bucket 与 Pages 绑定一致后：

```powershell
pnpm deploy
```

`pnpm deploy` 先构建，再由 `scripts/deploy.mjs` 发布到 Pages 的 `main` 生产分支，Pages 项目名不再硬编码，按以下顺序解析：

1. `CF_PAGES_PROJECT` 环境变量（推荐；Fork 后不必改任何脚本）；
2. 本地 `wrangler.toml` 的 `name`；
3. 默认值 `lucia-image`。

```powershell
$env:CF_PAGES_PROJECT = "your-pages-project"
pnpm deploy
```

若 R2 返回 `Please enable R2 through the Cloudflare Dashboard [code: 10042]`，请先在 Cloudflare Dashboard 的 `Storage & databases` → `R2` 中开通服务。

### 部署后冒烟

```powershell
pnpm smoke:live
```

只读冒烟测试，不写业务数据，默认目标是线上 `https://bonvoyage.dpdns.org`；用 `SMOKE_BASE_URL` 指向别的实例，例如本地 `pnpm dev:pages`：

```powershell
$env:SMOKE_BASE_URL = "http://127.0.0.1:8788"
pnpm smoke:live
```

覆盖的检查：

- 首页 200、返回 SPA 外壳、带 `nosniff`；`og:url` 与目标域名一致（域名回退的回归护栏）。
- `/api/images` 列表契约（`images` / `cursor` / `hasMore` / `total`）以及 `limit=2` 的页大小。
- `limit` 非数字时回退默认页大小，而不是返回空页。
- 无效 `cursor` 返回 400，而不是从第 1 页重来。
- 匿名 `GET /api/auth` 可用且未认证；匿名 `GET /api/collections` 返回 401。
- `/api/images/<bogus>`、`/api/raw/<bogus>`、`/api/thumb/<bogus>` 均为 404。
- 在浏览器 DevTools → Network 里确认落地页/背景图取的是 `.avif` 或 `.webp`（而不是回退的 `.jpg`），且响应头带 `Cache-Control: public, max-age=604800`。

只有加 `--include-auth`（`pnpm smoke:live --include-auth` 或 `node scripts/smoke-live.mjs --include-auth`）才会额外发一次错误密码 `POST /api/auth`，用来确认限流命中时状态码可与「密码错误」区分（会在 R2 的 `auth-rate/` 前缀写一条记录）。任一检查失败退出码为 1。

### 响应头与静态资源缓存

`public/_headers` 是 Cloudflare Pages 的规则文件（路径行 + 两个空格缩进的 `Header: value`），Pages 会合并所有命中的规则：

- `/*`：`X-Content-Type-Options: nosniff`、`Referrer-Policy: strict-origin-when-cross-origin`、`X-Frame-Options: DENY`、`Permissions-Policy`。
- `/assets/*`：`Cache-Control: public, max-age=31536000, immutable`。Vite 产物文件名带内容 hash，可以长期缓存；HTML 不受影响。
- `/*.avif`、`/*.webp`、`/bg.jpg`、`/bg-mobile.jpg`、`/starfield-bg.jpg`：`Cache-Control: public, max-age=604800`。这些是 `public/` 根目录下的图片，文件名**不带**内容 hash，所以**不能** `immutable`——同一个 URL 换内容时回访用户会被旧副本挡住。改图的两个办法：改名（如 `bg.v2.webp`）或部署后手动 purge。

若线上 `/assets/*` 仍是旧的 `max-age=14400`，说明 Cloudflare 控制台另有 Cache Rule 覆盖了 `_headers`，需要在 Dashboard 里核对（待确认，见 `OPTIMIZATION-PRD-V2.md` 的 D-3）。

待办：HTML 响应目前没有 `Content-Security-Policy` 与 `Strict-Transport-Security`，需单独评估后再加，本轮不做（见 `OPTIMIZATION-PRD-V2.md` 的 C4）。

## 静态资源（图片与字体）

### 图片变体

`public/` 里的大图同时提供三种格式，浏览器按支持情况只下载一档：

| 文件 | 格式 | 用途 |
| --- | --- | --- |
| `bg.avif` / `bg.webp` / `bg.jpg` | 1920×1080 / 降采样 1280×720 JPEG | 落地页桌面背景；`.jpg` 只是无 WebP 支持时的回退 |
| `bg-1280.avif` / `bg-1280.webp` | 1280×720 | 桌面 `srcset` 小档 |
| `bg-mobile.avif` / `bg-mobile.webp` / `bg-mobile.jpg` | 1080×1920 / 回退 720×1280 | 落地页移动背景 |
| `bg-mobile-720.avif` / `bg-mobile-720.webp` | 720×1280 | 移动 `srcset` 小档 |
| `starfield-bg.avif` / `starfield-bg.webp` / `starfield-bg.jpg` | 1920×1080 | 画廊星空背景（CSS `image-set()` 选格式） |

单次访问实际只取一档：画廊背景 1636KB → 78KB、落地页桌面 1774KB → 154KB、移动 1026KB → 76KB（括号内为 4K 原图体积）。

**4K 原图不再随仓库发布**：它们被移到 `scripts/asset-originals/`，该目录已在 `.gitignore` 里。`scripts/generate-image-variants.py` 可以重新生成全部变体，但**前提是手里有 4K 原图**（脚本会从 `public/*.jpg` 备份到 `scripts/asset-originals/`，再用 Pillow 输出 AVIF/WebP 与降采样 JPEG 回退）。新克隆的仓库没有原图，只有已生成的变体。

### 字体

字体仍是 **Google Fonts**（不是自托管）。加载方式从 `src/assets/main.css` 顶部的两条 `@import` 改成 `index.html` 里的 `<link rel="preconnect">` ×2 + `<link rel="stylesheet">` ×2，去掉了「CSS → CSS → 字体」的串行阻塞链。字体族、字重与 `display=swap` 参数与改动前一致。

### 首屏体积（`pnpm build` + 上线实测）

| 指标 | 数值 |
| --- | --- |
| 入口 chunk `index-*.js` | 2.45 kB（gzip 1.25 kB）；改造前入口 gzip 约 132 KB |
| `dist/` 总计 | 2.08 MB（36 个文件），其中图片 1.57 MB，非图片约 511 KB |
| 关键 vendor chunk（gzip） | `vue` 53.8 KB（vue + vue-router + pinia，常驻）、`GalleryView` 16.5 KB（`/` 与 `/i/:id`）、`photoswipe` 17.1 KB（打开灯箱时才加载）、`gsap` 27.4 KB（只在落地页播动画时加载） |
| 首访 `/` 实际传输（gzip） | 约 148.0 KB → 126.4 KB（−14.6%，本轮验收实测） |

路由全部懒加载：`/` 与 `/i/:id` 共用 `GalleryView` 的 chunk，`/admin` 单独懒加载，匿名访客不会下载管理端代码。

## 可观测

### 健康检查 `GET /api/health`

admin-only 的只读诊断端点：它读聚合索引、再列一遍 `meta/` 做比对，**绝不触发重建**（诊断端点顺手改写被诊断对象，等于毁掉自己的观测信号）。非 admin 一律返回 **404** 而不是 401——401 等于告诉探测者"这里存在一个受保护端点"。

```bash
curl -H "x-admin-token: <token>" https://bonvoyage.dpdns.org/api/health
```

```powershell
Invoke-RestMethod https://bonvoyage.dpdns.org/api/health -Headers @{ "x-admin-token" = "<token>" }
```

响应恰好 7 个字段：

```json
{
  "ok": true,
  "indexCount": 208,
  "metaCount": 208,
  "drift": { "missing": [], "extra": [] },
  "stamp": { "count": 208, "builtAt": "2026-10-25T16:04:11.000Z" },
  "tagsMissing": 3,
  "checkedAt": "2026-10-25T16:20:02.000Z"
}
```

| 字段 | 含义 |
| --- | --- |
| `ok` | 索引存在，且 `missing` / `extra` 都为空 |
| `indexCount` / `metaCount` | 索引条目数 / `meta/*.json` 数量 |
| `drift.missing` / `drift.extra` | 有 meta 但索引里没有 / 索引里有但 meta 已不存在（id 数组，已排序） |
| `stamp` | 索引写入时记下的 `{ count, builtAt }`；索引或 stamp 缺失时为 `null` |
| `tagsMissing` | 索引中标签为空的条目数；索引不存在时为 `null`（不伪造 0） |
| `checkedAt` | 本次检查时间（ISO 8601） |

漂移定义只有一份：`functions/_shared/meta-index.js` 的 `inspectIndexDrift`。`GET /api/images?verify=1`（同样 admin-only；匿名请求会忽略该参数并按普通列表返回）与 `/api/health` 共用它。

### 结构化日志

所有 Functions 日志都走 `functions/_shared/log.js` 的 `log(level, event, fields, env)`（快捷方式 `logInfo` / `logWarn` / `logError`）。每次调用输出**一行 JSON**，可以直接被 `wrangler tail` / Logpush 按事件名过滤：

```bash
# 实时看某个 Pages 项目的 Functions 日志（--format json 输出单行 JSON）
pnpm dlx wrangler pages deployment tail --project-name your-pages-project --format json

# 只看标签失败
pnpm dlx wrangler pages deployment tail --project-name your-pages-project --format json \
  | grep '"event":"tag_fail"'

# 只看索引写入失败，并区分是哪条写入路径
pnpm dlx wrangler pages deployment tail --project-name your-pages-project --format json \
  | grep '"event":"index_write_fail"'
```

PowerShell 里把 `grep` 换成 `Select-String`：

```powershell
pnpm dlx wrangler pages deployment tail --project-name your-pages-project --format json |
  Select-String '"event":"tag_fail"'
```

字段约定：

- 固定三件套 `level`（`info` / `warn` / `error`）、`event`（snake_case）、`ts`（ISO 8601）。
- 请求路径上的事件通常带 `requestId`，取自 Cloudflare 的 `cf-ray`；本地或测试环境没有该头时用 8 位随机 id。少数在共享模块内部触发、拿不到 `Request` 的事件（如 `tag_raw_response`、`index_rebuild_*`）只有事件自身的上下文字段。
- 其余字段是事件自己的上下文（id / 计数 / 耗时），**不含请求 URL 与请求头**。
- 单行有上限：字符串截断到 300 字符、数组最多 20 项、对象最多 40 键、嵌套深度 3；`Error` 只记 `{ name, message }`（不含堆栈）；循环引用记 `[circular]`。
- 日志**永不抛错**：序列化或写 console 失败都被吞掉，不会把一次正常请求变成 500。

脱敏边界：管理员密码、admin token、share token 从不作为字段传入；字段名命中 `password` / `token` / `authorization` / `cookie` / `share` / `secret` / `signature` / `apikey`（大小写不敏感）时，值一律替换成 `[redacted]`。模型输出只记 `length` 与前 200 字符（`tag_raw_response`），不记完整响应体。

可选 Analytics Engine：Worker 上有 `ANALYTICS` binding 时，`log()` 会额外写一个数据点（`indexes: [event]`、`blobs: [level, event, requestId]`、`doubles: [ms]`）；没有该 binding 时静默跳过，**不需要任何部署侧配置**。

### 事件清单

| 事件 | 级别 | 触发条件 | 关键字段 |
| --- | --- | --- | --- |
| `auth_login_ok` | info | 密码正确、签发 token | `requestId`, `ms` |
| `auth_login_failed` | warn | 登录被拒（HTTP 401） | `requestId`, `reason`（`invalid-credentials` / `unavailable`） |
| `auth_rate_limited` | warn | 命中每 IP 每分钟 5 次上限（HTTP 429） | `requestId`, `retryAfterSeconds` |
| `auth_rate_store_unavailable` | error | R2 限流存储异常（fail-closed，仍返回 401） | `requestId`, `error` |
| `token_version_normalized` | warn | `ADMIN_TOKEN_VERSION` 不是字符串，被 `String()` 归一 | `receivedType` |
| `upload_ok` | info | 单张图写完 R2 与索引 | `requestId`, `imageId`, `clientId`, `bytes`, `hasThumbnail`, `ms` |
| `upload_failed` | error | 单张图写 R2 失败（该张 500，同批其余继续） | `requestId`, `clientId`, `error` |
| `upload_batch` | info | 一次上传请求收尾（单张或批量） | `requestId`, `batch`, `requested`, `succeeded`, `failed`, `ms` |
| `tag_ok` | info | 后台 AI 打标签成功并 patch 索引 | `requestId`, `imageId`, `tagCount`, `indexed`, `ms` |
| `tag_fail` | error | 后台 AI 打标签失败（上传本身仍成功） | `requestId`, `imageId`, `ms`, `error` |
| `tag_generation_failed` | error | Workers AI 调用本身抛错 | `model`, `error` |
| `tag_raw_response` | warn | 模型输出解析不出 JSON，记截断原文 | `model`, `length`, `preview`（前 200 字符） |
| `index_write_fail` | error | 任意索引写失败（多数路径随后删除索引，强制下次重建） | `requestId`（部分）, `kind`, `error`, `count` / `imageId`（按 kind）；`kind` ∈ `stamp` / `rebuild` / `upload_commit` / `tag_patch` / `delete` / `patch` / `collection_cascade` / `collection_delete` |
| `index_rebuild_failed` | error | 列表路径重建索引失败（`GET /api/images` 返回 503） | `requestId`, `error` |
| `index_rebuild_aborted` | error | 重建时某条 meta 读不出来 → 中止，旧索引原样保留 | `key`, `error` |
| `index_rebuild_skipped` | warn | 重建扫描期间 meta 被并发删掉，跳过 | `count` |
| `index_visibility_healed` | warn | 读取时按合集可见性自愈修正了索引条目 | `imageId`, `from`, `to` |
| `index_verified` | info | `GET /api/images?verify=1` 漂移巡检 | `requestId`, `ok`, `indexCount`, `metaCount`, `missing`, `extra` |
| `collections_index_invalid` | error | 合集索引内容不是数组，退回按单图可见性 | —（固定的 `message`） |
| `collections_index_read_failed` | error | 合集索引读取失败 | `error` |
| `share_read` | info | 带 `?share=` 且令牌校验通过 | `requestId`, `imageId` |
| `share_read_denied` | warn | 带 `?share=` 但被拒（返回 404） | `requestId`, `imageId` |
| `share_rotated` | info | `PATCH` 的 `share: "rotate"` 成功 | `requestId`, `imageId` |
| `share_revoked` | info | `PATCH` 的 `share: "revoke"` 成功 | `requestId`, `imageId` |
| `purge` | info | 公开图转非 public 或删除公开图时清 Cache API | `requestId`, `imageId`, `urlCount`, `versionedThumb` |
| `collection_visibility_cascade` | info | 合集改可见性、级联成员全部成功 | `requestId`, `collectionId`, `visibility`, `members`, `updated` |
| `collection_cascade_partial_fail` | error | 级联部分失败（HTTP 500，响应带 `failed` 列表） | `requestId`, `collectionId`, `targetVisibility`, `updated`, `failed[]` |
| `collection_member_write_failed` | warn | 单个成员 meta 写失败 | `requestId`, `kind`（`cascade` / `delete`）, `key`, `error` |
| `backfill_batch` | info | 一批补标签收尾 | `requestId`, `updated`, `skipped`, `failed`, `remaining`, `indexPatchFailed` |
| `backfill_acl_changed` | warn | 补标签期间该图的可见性/合集/隐藏被改，跳过写 `tags` | `requestId`, `key` |
| `backfill_tag_failed` | error | 单张补标签失败（AI 报错或没产出标签） | `requestId`, `key`, `error` |
| `backfill_index_patch_failed` | error | 补标签后索引 patch 失败（随后删除索引） | `requestId`, `imageId`, `error` |
| `health_checked` | info | `/api/health` 被管理员调用 | `requestId`, `ok`, `indexPresent`, `indexCount`, `metaCount`, `missing`, `extra`, `tagsMissing`, `ms` |
| `health_denied` | warn | 非管理员访问 `/api/health`（返回 404） | `requestId` |

## 数据布局

```text
meta/_index.json          # 图片列表聚合索引（列表性能关键：GET /api/images 只读它）
meta/{id}.json            # 单张图片元数据与 AI 标签
collections/_index.json   # 合集列表
images/{id}/{name}        # 原图
thumbs/{id}/{id}.{webp|jpg} # 720px 缩略图（优先 WebP，回退白底 JPEG）
auth-rate/{ipHash}/...      # 登录限流记录（需配生命周期规则清理）
```

图片详情页使用 `/i/:id`；原图、灯箱大图档与缩略图分别由 `/api/raw/:id`、`/api/large/:id`、`/api/thumb/:id` 提供。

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
| `pnpm check` | 运行测试、前后端类型检查（`vue-tsc` + `tsc -p tsconfig.functions.json`）与项目自检 |
| `pnpm deploy` | 构建并部署到 Cloudflare Pages 的 `main` 分支；项目名取自 `CF_PAGES_PROJECT` / `wrangler.toml` |
| `pnpm smoke:live` | 只读线上冒烟测试；`SMOKE_BASE_URL` 可改目标，`--include-auth` 额外验证限流状态码 |

## 协作

项目保留完整 Trellis 协作上下文。开始贡献前请阅读 [`AGENTS.md`](./AGENTS.md) 与 [`.trellis/spec/frontend`](./.trellis/spec/frontend/index.md)，修改行为时以源码、测试和可执行配置为准。

---

<p align="center">为自己的图片，留一块安静的云端空间。</p>
