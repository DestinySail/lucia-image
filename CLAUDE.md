# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概述

Lucia Image — 个人免费图床。Vue 3 SPA 前端 + Cloudflare Workers（Static Assets）后端，图片存储在 Cloudflare R2，使用 Workers AI 自动生成中文标签。

线上: `https://bonvoyage.dpdns.org`

## 常用命令

```powershell
pnpm install          # 安装依赖
pnpm dev              # cf dev（@cloudflare/vite-plugin，本地同时运行 Vue HMR 与 Worker；可选 VITE_DEV_API_PROXY）
pnpm build            # vue-tsc --noEmit && cf build
pnpm test             # node --test 跑 src/**/*.test.ts 与 functions/**/*.test.js
pnpm deploy           # vue-tsc --noEmit && cf deploy（依据 cloudflare.config.ts 部署到 Cloudflare Workers）
pnpm smoke:live       # 只读线上冒烟（默认 https://bonvoyage.dpdns.org，可用 SMOKE_BASE_URL 覆盖）
pnpm check            # test + vue-tsc + tsc -p tsconfig.functions.json + scripts/self-check.js 自检
```

> **部署说明**: 配置文件为 `cloudflare.config.ts`，读取本地 `.env` 中的 `CF_WORKER_NAME`、`CF_R2_BUCKET` 与可选 `CF_CUSTOM_DOMAIN`，本地开发密钥放在 `.dev.vars`（如 `ADMIN_PASSWORD`、`ADMIN_TOKEN_VERSION`）。`pnpm deploy` 执行 `vue-tsc --noEmit && cf deploy` 完成构建与发布。部署后访问 `https://bonvoyage.dpdns.org`，等待 1-2 分钟边缘生效，再跑一次 `pnpm smoke:live`。

> **线上冒烟**: `pnpm smoke:live` 只发 GET，覆盖首页 200 与 `og:url` 回归（D-1）、`/api/images` 列表契约、`limit` 非数字兜底、无效 `cursor` 被拒 400、匿名 `GET /api/auth` 与 `GET /api/collections` 的 401、`/api/images|raw|thumb/<bogus>` 404；只有加 `--include-auth`（`node scripts/smoke-live.mjs --include-auth`）才额外发一次错误密码 `POST /api/auth` 验证限流状态码（会在 `auth-rate/` 写一条记录）。任一检查失败退出码为 1。

## 技术栈

- **前端**: Vue 3 + Vue Router + Pinia + Vite 8 + TypeScript
- **样式**: Tailwind CSS v4 + shadcn-vue (reka-ui) + Lucide 图标；字体仍是 Google Fonts，由 `index.html` 的 `preconnect` ×2 + `<link rel="stylesheet">` ×2 加载（`main.css` 不再 `@import` 字体，避免 CSS→CSS→字体串行阻塞）
- **图片展示**: PhotoSwipe 5（灯箱）+ @yeger/vue-masonry-wall（瀑布流布局）
- **后端**: Cloudflare Workers + Static Assets（Worker 入口 `functions/worker.js`，配置在 `cloudflare.config.ts`；`/api/*` 与 `/i/*` 通过 `assets.runWorkerFirst` 进入 Worker，SPA 回退由 `assets.notFoundHandling = "single-page-application"` 处理）
- **存储**: Cloudflare R2（binding: `IMAGE_BUCKET`，bucket 名通过 `.env` 中的 `CF_R2_BUCKET` 传入 `cloudflare.config.ts`）
- **AI**: Cloudflare Workers AI（`@cf/meta/llama-3.2-11b-vision-instruct`）生成中文标签
- **包管理**: pnpm（单包仓库，根 `pnpm-workspace.yaml` 声明 `packages: [.]` 与 `allowBuilds`）

## 架构

### 前端路由

| 路径 | 组件 | 说明 |
|------|------|------|
| `/` | `GalleryView` | 首页瀑布流；未登录且无公开图时显示落地页 / 空态 |
| `/i/:id` | `GalleryView` | 分享页，通过 `selectedId` 打开指定图片灯箱 |
| `/admin` | `AdminView` | 管理后台（上传/删除），需登录 |

### 后端 API（Worker 入口 `functions/worker.js`，处理器位于 `functions/` 目录）

| 路径 | 文件 | 说明 |
|------|------|------|
| `POST /api/auth` | `api/auth.js` | 验证管理密码（header: `x-admin-password`）→ `{ ok, token }`；密码错 401，限流命中 429 + `Retry-After: 60` |
| `GET /api/auth` | `api/auth.js` | 校验 `x-admin-token` → `{ authenticated }` |
| `DELETE /api/auth` | `api/auth.js` | 无状态登出端点（服务端不存会话，前端只清 `sessionStorage`） |
| `GET /api/images` | `api/images/index.js` | 分页 + 搜索 + 合集过滤：`limit`（默认 24、上限 100，**非数字回退 24**）、`search`、`collection`、`cursor`；无效 `cursor` 返回 **400** `Invalid cursor`；响应 `{ images, cursor, hasMore, total }`。管理员带 `?verify=1` 改为只读漂移巡检（匿名请求忽略该参数） |
| `POST /api/images` | `api/images/index.js` | 上传图片（FormData，单张或 1–3 张批量）；先写 R2 返回 **201**，标签由 `waitUntil` 异步生成 |
| `GET /api/images/[id]` | `api/images/[id].js` | 单张图片详情；unlisted 图需 `?share=<token>` |
| `PATCH /api/images/[id]` | `api/images/[id].js` | 需认证：`visibility` / `hidden` / `tags`（≤20 项、每项 ≤30 字）/ `collectionIds` / `share: "rotate" \| "revoke"`（rotate 只返回一次明文 `shareToken`） |
| `DELETE /api/images/[id]` | `api/images/[id].js` | 删除图片（需认证），同步更新索引并 purge 缓存 |
| `GET /api/collections` | `api/collections.js` | 合集列表（需认证；匿名 401） |
| `POST /api/collections` | `api/collections.js` | 新建合集 `{ name, visibility }` |
| `PATCH /api/collections` | `api/collections.js` | 改名 / 改可见性（body 带 `id`；改可见性会级联更新成员图的 meta 与索引） |
| `DELETE /api/collections` | `api/collections.js` | 删除合集（body 带 `id`），同时把该合集从成员图的 `collectionIds` 移除 |
| `GET /api/raw/[id]` | `api/raw/[id].js` | 原图直链；公开图走 Cache API，私密图 `no-store` |
| `GET /api/large/[id]` | `api/large/[id].js` | 灯箱大图档（1600px）；公开 JPEG/PNG/AVIF 且宽度 > 1600 或未知时经 `cf.image` 生成确定性 WebP（不传 `cacheEverything`/`cacheTtl`），其余与非公开图直读 R2 原图 |
| `GET /api/thumb/[id]` | `api/thumb/[id].js` | 缩略图；无缩略图时用 Cloudflare Image Resizing 回源原图（确定性 WebP） |
| `POST /api/tags/backfill` | `api/tags/backfill.js` | 为旧图片补标签（需认证，批量处理；只写 `tags` 字段） |
| `GET /api/health` | `api/health.js` | admin-only 只读健康检查；**非 admin 返回 404**；返回 `ok` / `indexCount` / `metaCount` / `drift{missing,extra}` / `stamp` / `tagsMissing` / `checkedAt` 共 7 个字段；**绝不触发重建**；`tagsMissing` 在索引缺失时为 `null` |
| `GET /i/[id]` | `i/[id].js` | 通过 `assets.runWorkerFirst` 进入 Worker，返回 `index.html`；仅对 `public` 图注入转义后的 OpenGraph / Twitter Card 预览标签，`private`/`unlisted` 原样返回默认壳 |

其余前端路由（包括 `/admin`）由 `cloudflare.config.ts` 中的 `assets.notFoundHandling = "single-page-application"` 直接回退到静态 `index.html`。

### R2 存储结构

```
meta/_index.json        # 图片列表聚合索引（列表性能关键：GET /api/images 只读它，不逐张读 meta）
meta/{id}.json          # 图片元数据（tags, imageKey, thumbnailKey, visibility, hidden, collectionIds, 尺寸等）
collections/_index.json # 合集列表（id / name / visibility）
images/{id}/{name}      # 原图
thumbs/{id}/{id}.{webp|jpg} # 缩略图（720px，优先 WebP，回退白底 JPEG）
auth-rate/{ipHash}/...  # 登录限流记录，按分钟分键（需配生命周期规则清理）
```

### 状态管理（Pinia store: `src/stores/images.ts`）

- `images` — 图片列表；空库不注入内置 demo，由 Welcome / 空态 UI 处理
- `isAuthenticated` / `adminToken` — 登录换取 8 小时签名 token，存在 `sessionStorage["lucia_admin_token"]`（会话级，关标签页失效；**不用** localStorage）
- 上传用 `XMLHttpRequest` 实现进度追踪；多文件并发度 3
- `backfillMissingTags()` 可为旧图片分批补标签

### 标签生成流程

1. 上传时前端单次解码图片并生成 720px 缩略图（优先 WebP，回退白底 JPEG）
2. 缩略图随原图一起 POST 到 `/api/images`
3. 后端先写 R2（`tags: []`）并返回 **201**；再用 `waitUntil` 后台调用 `generateTags()`（`functions/_shared/tags.js`）
4. Workers AI 返回 3–5 个中文标签（代码上限 8 个）后写回 meta 并增量 patch 聚合索引；失败只打日志，不拖垮上传
5. `backfill` 端点用于给已有但无标签的旧图片补标签，优先用缩略图，无缩略图则用原图；成功时增量 patch 索引。补标签只写 `tags`：写前重读最新 meta，若 `visibility` / `collectionIds` / `hidden` 已与快照不同则放弃该张（避免覆盖管理员的并发修改）

### 前端关键模式

- `usePhotoSwipe` composable 按 DOM 视觉位置排序（非 DOM 顺序），保证瀑布流中灯箱浏览顺序正确
- `GalleryGrid` 用 MasonryWall，支持 2-5 列自适应；卡片上 hover 显示删除按钮和标签
- `ImageMedia` 用缩略图 URL 加载，保留宽高比避免布局抖动
- shadcn-vue 组件在 `src/components/ui/` 下（button, dialog, input, progress）
- `/api/auth` 用 `x-admin-password` 登录；其余受保护接口只接受 `x-admin-token`
- **路由全部懒加载**（`src/router.ts`）：`/` 与 `/i/:id` 指向同一个 `() => import("./views/GalleryView.vue")`，共用同一个 chunk；`/admin` 单独懒加载，匿名首访不下载管理端代码
- **分包用 Rolldown 原生 `codeSplitting.groups`**（`vite.config.ts`，带 `priority`）：`vue`（vue + vue-router + pinia）、`vueuse`、`reka-ui`、`gsap` 四组。**不是 `output.manualChunks`** —— Vite 8 / Rolldown 下对象写法不支持，函数写法会把 `@vue/runtime-core` 之类卷进 reka-ui（实测该 chunk 从 32KB 涨到 142KB）。`photoswipe` 刻意**不**分组，交给静态/动态 import 边界自动拆
- **`gsap` 走动态 `import()`**（`WelcomeView.vue`）：只在真要播落地页动画时加载；`prefers-reduced-motion: reduce` 时完全不加载，直接给最终态
- 落地页与背景图用 `<picture>` + `srcset`（AVIF → WebP → 降采样 JPEG 回退），画廊星空背景用 CSS `image-set()` 选格式

### Cloudflare 绑定

- `IMAGE_BUCKET` — R2 bucket binding（在 `cloudflare.config.ts` 中配置，bucket 名取自 `.env` 中的 `CF_R2_BUCKET`）
- `AI` — Workers AI binding（在 `cloudflare.config.ts` 中配置）
- `ADMIN_PASSWORD` — 环境变量/secret，线上在 Cloudflare Worker 密钥中配置，本地放在 `.dev.vars`
- `ADMIN_TOKEN_SECRET`（可选，推荐）— 独立于登录密码的管理 token HMAC 签名密钥；未设置时回退使用 `ADMIN_PASSWORD`
- `ADMIN_TOKEN_VERSION`（可选）— 混入管理 token HMAC；变更后全部旧 token 立即失效（紧急吊销，不必改密码）

登录限流记录写入 R2 的 `auth-rate/` 前缀，同一 IP 每分钟最多 5 次；生命周期规则在 1 天后清理残留记录。

公开图的 raw/thumb/large 使用 Cache API；visibility 降为非 public 或删除 public 图时，通过 `functions/_shared/cache.js` 的 `purgeImageCaches` 清除 raw、thumb、large 与当前 `?v=` 缩略图变体。

静态资源与响应头：

- `public/_headers`（Workers Static Assets 响应头规则文件）：`/*` 四条安全头（`nosniff`、`Referrer-Policy`、`X-Frame-Options`、`Permissions-Policy`）；`/assets/*` → `Cache-Control: public, max-age=31536000, immutable`（Vite 产物带 hash）；`/*.avif`、`/*.webp`、`/bg.jpg`、`/bg-mobile.jpg`、`/starfield-bg.jpg` → `public, max-age=604800`（根目录文件名**不带** hash，不能设为 immutable；换图要改名或部署后 purge）。HTML 目前无 CSP 与 HSTS。
- `public/` 的背景图同时提供 AVIF / WebP / 降采样 JPEG 回退，单次访问只取一档。4K 原图在 `scripts/asset-originals/`（已 gitignore，不随仓库发布）；`scripts/generate-image-variants.py`（Python + Pillow）用 4K 原图重新生成全部变体，新克隆的仓库没有原图、只有生成好的变体。

### 可观测（日志与健康检查）

- 日志唯一出口是 `functions/_shared/log.js`：`log(level, event, fields, env)`（快捷方式 `logInfo` / `logWarn` / `logError`）。每次输出**一行 JSON**：固定 `level` / `event` / `ts`，加事件自己的字段；请求路径上的事件通常带 `requestId`（取自 `cf-ray`，缺失时 8 位随机）。
- 硬约束：日志**永不抛错**（序列化/console 失败都吞掉）；字符串截断 300 字符、数组 ≤20 项、对象 ≤40 键、深度 3；`Error` 只记 `{ name, message }`；循环引用记 `[circular]`。
- 脱敏：密码、admin token、share token 从不作为字段传入；字段名命中 `password` / `token` / `authorization` / `cookie` / `share` / `secret` / `signature` / `apikey`（大小写不敏感）时值替换成 `[redacted]`；模型输出只记 `length` + 前 200 字符。日志**不含**请求 URL 与请求头。
- 可选 Analytics Engine：有 `ANALYTICS` binding 才写数据点，没有就静默跳过，**不需要部署侧配置**。
- 事件共 34 个，逐条触发条件与关键字段见 README 的[事件清单](./README.md#可观测)；按域分组：`auth_*`、`upload_*`、`tag_*`、`index_*`、`share_*`、`purge`、`collection_*`、`backfill_*`、`health_*`。
- 排查入口：`pnpm exec cf observability tail --worker <worker-name>`（按行输出 JSON），再配合 `Select-String` 或 `grep` 按 `'"event":"tag_fail"'` 等片段过滤。
- `GET /api/health`（admin-only，非 admin 一律 404）返回 `ok` / `indexCount` / `metaCount` / `drift{missing,extra}` / `stamp` / `tagsMissing` / `checkedAt`；**只读、绝不触发重建**。漂移定义只有一份：`_shared/meta-index.js` 的 `inspectIndexDrift`，`GET /api/images?verify=1`（admin-only）共用。

## self-check 脚本

`scripts/self-check.js`（约 610 行、215 条断言）混合了两类检查：

- **静态字符串断言**：UI 文案、路由、组件结构、`README`/`CLAUDE` 文档口径。
- **handler 级冒烟**：用内存 R2 替身直接 `import` `functions/` 里的 handler 跑少量行为断言（登录、合集、列表、上传、backfill、raw/thumb）。

运行：`node scripts/self-check.js` 或 `pnpm check`（后者先跑 `pnpm test`）。它只能证明"文案与结构没有被无意删改"，**不能替代行为测试**；成体系的行为覆盖在 `functions/**/*.test.js` 与 `src/**/*.test.ts`（`pnpm test`）。

## Agent skills

### Issue tracker

GitHub Issues（`gh` CLI），PRs 不作为 triage 来源。详见 `docs/agents/issue-tracker.md`。

### Triage labels

使用默认标签：`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`。详见 `docs/agents/triage-labels.md`。

### Domain docs

单上下文布局：`CONTEXT.md` + `docs/adr/`。详见 `docs/agents/domain.md`。
