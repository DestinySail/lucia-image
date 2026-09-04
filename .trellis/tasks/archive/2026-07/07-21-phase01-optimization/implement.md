# Implement: Phase 0/1 Optimization

## Checklist (ordered)

### 1. Shared cache helper + wire purge
- [ ] Add `functions/_shared/cache.js` with `thumbnailCacheVersion(meta)` + `purgeImageCaches(request, id, { thumbnailVersion })`
- [ ] Call from `functions/api/images/[id].js` PATCH (public→non-public) and DELETE
- [ ] Call from `functions/api/collections.js` when members leave public
- [ ] Verify: same version formula as `thumbnailUrl` in images APIs

### 2. Auth token version
- [ ] `functions/_shared/auth.js`: sign payload includes optional `ADMIN_TOKEN_VERSION`
- [ ] Unit tests for expire / bad sig / version mismatch / no-version compat

### 3. Index patch + backfill
- [ ] `meta-index.js`: `patchIndexItem(env, id, patch)`
- [ ] `tags/backfill.js`: patch tags into index; only delete INDEX_KEY on patch failure
- [ ] README 一行运维：`scripts/rebuild-r2-index.mjs`

### 4. Async upload tags
- [ ] `POST` images: write meta with `tags: []` first; `waitUntil` generateTags → put meta → patchIndexItem
- [ ] Do not fail upload on AI error; optional log
- [ ] Keep thumbnail-missing warning if no thumb

### 5. Frontend upload concurrency
- [ ] `UPLOAD_CONCURRENCY = 3` in store
- [ ] Refactor `uploadFiles` / `uploadUrls` to pool
- [ ] 401 aborts remaining work + logout
- [ ] Progress status: after xhr done → `done` (not blocked on server-side AI)

### 6. Blob URL LRU
- [ ] `gallery-loading.ts`: limit 40, touch on load, evict oldest
- [ ] Extend tests
- [ ] logout / full list replace still `releaseAuthenticatedThumbnails`

### 7. Docs align
- [ ] README: sessionStorage 会话级；去掉/改 demo 误述（若有）
- [ ] CLAUDE.md: 同步 token / demo / 异步标签简述
- [ ] `.env.example` / wrangler example: `ADMIN_TOKEN_VERSION` 可选注释
- [ ] self-check: 断言 sessionStorage 策略与文档关键词一致（避免再漂移）

### 8. Tests + check
- [ ] `functions/_shared/access` 逻辑可测：抽纯函数或直接测现有 export（node --experimental-vm-modules / 复制纯函数到 testable 文件）
- [ ] Prefer: small pure helpers in shared files already exportable
- [ ] Update `package.json` `test` script to run all `**/*.test.ts` or list files
- [ ] `pnpm check` green

## Validation

```powershell
pnpm test
pnpm check
```

Manual smoke (deploy or `pnpm dev:pages` + proxy):

1. Login → upload 1 image → appears with maybe empty tags
2. Set public → anonymous can open raw/thumb
3. Set private → anonymous cannot
4. Delete public image → anonymous cannot
5. Upload 5 files → concurrent progress
6. Change ADMIN_TOKEN_VERSION → old session invalid

## Risk / rollback points

| Step | Risk | Rollback |
|------|------|----------|
| 4 async tags | waitUntil dropped → empty tags | await generateTags again |
| 2 version | mis-sign locks all admins | unset env |
| 6 LRU | flicker | raise limit or disable eviction |
| 1 purge | wrong URL | fix version helper only |

## Files likely touched

- `functions/_shared/cache.js` (new)
- `functions/_shared/auth.js`
- `functions/_shared/meta-index.js`
- `functions/api/images/index.js`
- `functions/api/images/[id].js`
- `functions/api/collections.js`
- `functions/api/tags/backfill.js`
- `src/utils/gallery-loading.ts` + test
- `src/stores/images.ts`
- `README.md`, `CLAUDE.md`, `.env.example`, `wrangler.toml.example`
- `scripts/self-check.js`
- `package.json` (test glob)
- new test files under `functions/_shared/*.test.js` or `src/**/*.test.ts`

## Gate before start

- [x] prd.md decisions locked
- [x] design.md contracts written
- [ ] User reviews artifacts / approves implementation
- [ ] implement.jsonl / check.jsonl have real entries
- [ ] `task.py start` only after approval
