# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概述

Lucia Image — 个人免费图床。Vue 3 SPA 前端 + Cloudflare Pages Functions 后端，图片存储在 Cloudflare R2，使用 Workers AI 自动生成中文标签。

线上: `https://lucia-image.pages.dev`

## 常用命令

```powershell
pnpm install          # 安装依赖
pnpm dev              # Vite 本地热更新；默认不代理 /api，可设 VITE_DEV_API_PROXY
pnpm dev:pages        # build + wrangler pages dev（本地跑 Functions；remote 需在本地 wrangler.toml 显式开启）
pnpm build            # 类型检查 + Vite 构建到 dist/
pnpm deploy           # build + wrangler pages deploy 到正式环境（lucia-image.pages.dev）
pnpm check            # vue-tsc 类型检查 + scripts/self-check.js 自检
```

> **部署说明**: Cloudflare Pages 生产分支是 `main`，本地分支是 `master`。`pnpm deploy` 通过 `--branch main` 显式部署到生产环境。部署后访问 `https://lucia-image.pages.dev`，等待 1-2 分钟边缘生效。

## 技术栈

- **前端**: Vue 3 + Vue Router + Pinia + Vite 8 + TypeScript
- **样式**: Tailwind CSS v4 + shadcn-vue (reka-ui) + Lucide 图标
- **图片展示**: PhotoSwipe 5（灯箱）+ @yeger/vue-masonry-wall（瀑布流布局）
- **后端**: Cloudflare Pages Functions（文件路由，Node.js 风格）
- **存储**: Cloudflare R2（binding: `IMAGE_BUCKET`，bucket 名在本地 `wrangler.toml` 配置）
- **AI**: Cloudflare Workers AI（`@cf/meta/llama-3.2-11b-vision-instruct`）生成中文标签
- **包管理**: pnpm（monorepo，有 `pnpm-workspace.yaml`）

## 架构

### 前端路由

| 路径 | 组件 | 说明 |
|------|------|------|
| `/` | `GalleryView` | 首页瀑布流；未登录且无公开图时显示落地页 / 空态 |
| `/i/:id` | `GalleryView` | 分享页，通过 `selectedId` 打开指定图片灯箱 |
| `/admin` | `AdminView` | 管理后台（上传/删除），需登录 |

### 后端 API（`functions/` 目录）

| 路径 | 文件 | 说明 |
|------|------|------|
| `POST /api/auth` | `api/auth.js` | 验证管理密码（header: `x-admin-password`） |
| `GET /api/images` | `api/images/index.js` | 列出所有图片元数据 |
| `POST /api/images` | `api/images/index.js` | 上传图片（FormData），生成缩略图标签 |
| `GET /api/images/[id]` | `api/images/[id].js` | 单张图片详情 |
| `DELETE /api/images/[id]` | `api/images/[id].js` | 删除图片（需认证） |
| `GET /api/raw/[id]` | `api/raw/[id].js` | 原图直链，带边缘缓存 |
| `GET /api/thumb/[id]` | `api/thumb/[id].js` | 缩略图，带边缘缓存；无缩略图时用 Cloudflare Image Resizing |
| `POST /api/tags/backfill` | `api/tags/backfill.js` | 为旧图片补标签（需认证，批量处理） |
| `GET /i/[id]` | `i/[id].js` | SPA fallback，返回 `index.html` |
| `GET /admin` | `admin.js` | SPA fallback，返回 `index.html` |

### R2 存储结构

```
meta/{id}.json       # 图片元数据（tags, imageKey, thumbnailKey, 尺寸等）
images/{id}/{name}   # 原图
thumbs/{id}/{id}.jpg # 缩略图（720px JPEG）
```

### 状态管理（Pinia store: `src/stores/images.ts`）

- `images` — 图片列表；空库不注入内置 demo，由 Welcome / 空态 UI 处理
- `isAuthenticated` / `adminToken` — 登录换取 8 小时签名 token，存在 `sessionStorage["lucia_admin_token"]`（会话级，关标签页失效；**不用** localStorage）
- 上传用 `XMLHttpRequest` 实现进度追踪；多文件并发度 3
- `backfillMissingTags()` 可为旧图片分批补标签

### 标签生成流程

1. 上传时前端生成 720px JPEG 缩略图（Canvas）
2. 缩略图随原图一起 POST 到 `/api/images`
3. 后端先写 R2（`tags: []`）并返回 **201**；再用 `waitUntil` 后台调用 `generateTags()`（`functions/_shared/tags.js`）
4. Workers AI 返回 3-8 个中文标签后写回 meta 并增量 patch 聚合索引；失败只打日志，不拖垮上传
5. `backfill` 端点用于给已有但无标签的旧图片补标签，优先用缩略图，无缩略图则用原图；成功时增量 patch 索引

### 前端关键模式

- `usePhotoSwipe` composable 按 DOM 视觉位置排序（非 DOM 顺序），保证瀑布流中灯箱浏览顺序正确
- `GalleryGrid` 用 MasonryWall，支持 2-5 列自适应；卡片上 hover 显示删除按钮和标签
- `ImageMedia` 用缩略图 URL 加载，保留宽高比避免布局抖动
- shadcn-vue 组件在 `src/components/ui/` 下（button, dialog, input, progress）
- `/api/auth` 用 `x-admin-password` 登录；其余受保护接口只接受 `x-admin-token`

### Cloudflare 绑定

- `IMAGE_BUCKET` — R2 bucket binding（bucket 名见本地 `wrangler.toml` / `wrangler.toml.example`）
- `AI` — Workers AI binding
- `ADMIN_PASSWORD` — 环境变量/secret，线上在 Cloudflare Pages 中配置
- `ADMIN_TOKEN_VERSION`（可选）— 混入管理 token HMAC；变更后全部旧 token 立即失效（紧急吊销，不必改密码）

登录限流记录写入 R2 的 `auth-rate/` 前缀，同一 IP 每分钟最多 5 次；生命周期规则在 1 天后清理残留记录。

公开图的 raw/thumb 使用 Cache API；visibility 降为非 public 或删除 public 图时，通过 `functions/_shared/cache.js` 的 `purgeImageCaches` 清除 raw、thumb 与当前 `?v=` 缩略图变体。

## self-check 脚本

`scripts/self-check.js` 读取关键源文件做字符串断言，覆盖 UI 文案、路由、组件结构、API 行为等。运行: `node scripts/self-check.js` 或 `pnpm check`。

## Agent skills

### Issue tracker

GitHub Issues（`gh` CLI），PRs 不作为 triage 来源。详见 `docs/agents/issue-tracker.md`。

### Triage labels

使用默认标签：`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`。详见 `docs/agents/triage-labels.md`。

### Domain docs

单上下文布局：`CONTEXT.md` + `docs/adr/`。详见 `docs/agents/domain.md`。
