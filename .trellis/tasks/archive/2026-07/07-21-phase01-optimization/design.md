# Design: Phase 0/1 Optimization

## Boundaries

| 层 | 改动 |
|----|------|
| `functions/_shared/` | 新增 `cache.js`；扩展 `auth.js` version；扩展 `meta-index.js` patchItem |
| `functions/api/` | upload 异步标签；delete/patch/collections 调 purge；backfill 增量索引 |
| `src/utils/` | blob URL LRU；gallery-loading 测试扩展 |
| `src/stores/images.ts` | 并发上传队列 |
| 文档 | README / CLAUDE |
| 测试 | 新 `*.test.ts` / `*.test.js`（优先 node:test 可跑） |

不改：路由结构、UI 视觉、R2 key 布局、可见性语义（hidden ≠ visibility）。

## Contracts

### Auth token

```
token = `${expiresAt}.${hex(HMAC_SHA256(secret, payload))}`
payload = ADMIN_TOKEN_VERSION ? `${version}.${expiresAt}` : expiresAt
secret  = ADMIN_PASSWORD
```

- 未设置 `ADMIN_TOKEN_VERSION`：`payload === expiresAt`（与现网一致）。
- `createAdminToken` / `isAdmin` 必须同一规则。
- 文档：紧急吊销 = 改 `ADMIN_TOKEN_VERSION` 或改密码。

### Cache purge

```js
// functions/_shared/cache.js
purgeImageCaches(request, id, { thumbnailVersion?: string | null })
```

删除 Cache API 中至少：

1. `new URL(/api/raw/${id}, request.url)`
2. `new URL(/api/thumb/${id}, request.url)`
3. 若提供 version：`/api/thumb/${id}?v=${encodeURIComponent(version)}`

调用时机：

| 事件 | version 来源 |
|------|----------------|
| PATCH visibility public→非 public | `meta.thumbnailSize \|\| meta.uploadedAt \|\| meta.id`（与 `thumbnailUrl` 一致） |
| DELETE image | 同上（删前读 meta） |
| collections 批量降可见性 | 同上（已有 delete 无 v，一并修） |

注意：Cache API `delete` 按 Request URL 精确匹配；无法枚举所有历史 `?v=`。策略：

1. 删无 query + 当前 v（覆盖主路径）。
2. 降可见性后 private 响应已是 `no-store`；新请求不会回填 public 缓存。
3. 旧错误 v 的缓存条目会自然过期（immutable 1y）——**残留风险**记入已知限制；可选后续对 thumb 改为 shorter TTL。本阶段以「当前 v + 无 query」+ 正确 ACL 为准。

### Upload + async tags

```
POST /api/images (admin)
  validate → write image/thumb/meta (tags: [])
  upsertIndex(publicMeta)
  return 201 { image, tagsWarning?: null }
  waitUntil:
    generateTags(thumb) → put meta with tags → patchIndexItem tags
    on fail: log only
```

- 响应中 `tags` 可能为 `[]`；不再因 AI 失败返回 500。
- 若无 thumbnail：保持现有跳过 AI 的 warning 文案即可。
- `waitUntil` 在 Pages Functions 的 onRequest 上下文可用则用；若签名无 waitUntil，从 handler 参数解构（与 raw/thumb 一致）。

### Index patch

```js
// meta-index.js
async function patchIndexItem(env, id, patch) // patch: partial public fields
```

- readIndex → find id → Object.assign → writeIndex
- 无索引：noop 或 delete INDEX_KEY 强制下次 rebuild（选 **noop + 下次 list rebuild** 若 items null）
- backfill：每更新一张 meta 后 `patchIndexItem({ tags })`；整批结束后**不** `delete(INDEX_KEY)`，除非 patch 失败则 delete 触发 rebuild

### Blob URL LRU (frontend)

扩展 `gallery-loading.ts`：

```ts
const AUTH_THUMB_LIMIT = 40;
// touch on load; when size > 40 revoke oldest entries' object URLs and delete field
```

- `loadAuthenticatedThumbnail` 成功时 register/touch
- `releaseAuthenticatedThumbnails` 仍全量释放（logout / 替换列表）
- ImageMedia 出视口不强制 revoke（LRU 全局上界即可，实现更简单、闪烁更少）

### Concurrent upload

```ts
const UPLOAD_CONCURRENCY = 3;
// uploadFiles / uploadUrls: pool of 3 workers over remaining files
```

- 保持 progress items 数组与文件一一对应
- 401：logout 并取消后续（Abort 或 flag）

## Data flow

### Visibility downgrade

```
PATCH meta.visibility public→private
  → put meta
  → patch index visibility
  → purgeImageCaches(id, version)
```

### Upload

```
client thumb+file → POST
  → R2 image/thumb/meta(tags:[])
  → index upsert
  → 201
  → waitUntil AI → meta tags → index patch
```

## Compatibility

- 旧 token（无 version）：`ADMIN_TOKEN_VERSION` 未设时继续有效。
- 设 version 后全部旧 token 失效（预期）。
- 上传响应仍含 `image` + 可选 `tagsWarning`；客户端可不改即可工作；可选弱化「tagging」状态文案（上传完成即 done，不必等 AI）。

## Trade-offs

| 选择 | 代价 |
|------|------|
| waitUntil 补标签 | isolate 被掐可能丢后台任务 → tags 空；可 backfill 兜底 |
| LRU 非按视口 | 仍可能短暂持有屏外图；上界 40 可接受 |
| purge 不能枚举历史 v | 极旧 v 缓存可能残留至 TTL；ACL 仍挡匿名读 private meta 后… **等等**：thumb handler 先读 meta 再鉴权，private 返回 404 JSON，**不会**先 match cache 吗？ |

### Cache match 顺序（关键）

现 `thumb`/`raw`：

```
if public && caches.match → return cached
if !canRead → 404
```

**Bug 实质**：public 时写入 cache 的 key 是完整 request URL。若客户端之后带 admin token 请求 private 图，URL 可能不同。匿名请求 private 时 `isPublic` false，**不会** `caches.match`，直接鉴权失败。

那 P0-3 在「先 match 再鉴权」吗？读代码：

```js
const isPublic = imageVisibility(meta) === "public";
const cached = isPublic && caches.default.match(request);
```

是 **先读 meta 再决定是否用 cache**。因此 visibility 已 private 时，**不会**返回旧 public cache 体。

**真正风险**：

1. meta 仍 public 但业务想私有 → 逻辑 bug 别处。
2. meta 已 private，但 **CDN 层** `cdn-cache-control` 对 **URL 本身** 的边缘缓存：若请求不经过 Function 的 isPublic 检查……Pages Function 总会跑。`cf` 缓存可能缓存整个 Function 响应？

raw 设置了 `cache-control: public, max-age=31536000` 与 `cdn-cache-control`。Cloudflare 可能缓存 **整个 HTTP 响应** 在边缘，键为 URL。若 Function 对 private 返回 404 JSON，键仍是同一 URL 时可能……实际上 public 时缓存的是 **200 image**；private 时 Function 返回 404，**若边缘仍命中旧 200 image 而不进 Function**，则泄漏。

因此 purge 仍必要：清除边缘上该 URL 的 200 图片响应。设计保留 purge。

## Rollback

- 各改动独立 PR 式提交更好；单任务内按 implement 检查点可 `git revert` 单文件。
- 异步标签问题：恢复 upload 内 await generateTags。
- version 问题：去掉 env 即可。

## Testing strategy

| 模块 | 方式 |
|------|------|
| access / auth / cache URL builders | 纯函数 node:test（抽纯逻辑，避免 R2 mock） |
| gallery-loading LRU | node:test + 假 URL.revokeObjectURL 若需 |
| 端到端缓存 | 手工烟测清单（无本地 CF cache 时文档说明） |
