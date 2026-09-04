# Lucia Image Phase 0/1 优化

## Goal

按根目录 `OPTIMIZATION-PRD.md` 的一周最高 ROI 清单，完成正确性、安全与核心体验优化，使：缓存与索引行为可靠、文档与实现一致、上传不再被 AI 标签阻塞，并补上关键路径测试护栏。

## Background

- 产品：单用户个人图床；Cloudflare Pages Functions + R2 + Workers AI。
- 用户确认实现 `OPTIMIZATION-PRD.md` 默认 Phase 0 + 部分 Phase 1（8 项 ROI）。
- Token 实现用 `sessionStorage`（`lucia_admin_token`）；文档仍写「仅内存」。
- 列表空态不再注入 demo；`ImageItem.demo` 仍残留在类型/组件分支。
- public 图走 Cache API；visibility 降级/删除时 purge 可能漏 `?v=` 缩略图 URL。
- 上传 `POST /api/images` 在响应前同步 `generateTags`；AI 慢/失败拖累上传。
- backfill 成功后直接 `delete(INDEX_KEY)`，下次 list 可能全量 rebuild。
- Admin token = `expiresAt.HMAC(password)`，无版本号，无法单独吊销。
- 私密缩略图用 authenticated blob URL；滚动后缺少上界释放。
- 多文件上传完全串行。
- 自动化测试几乎只有 `gallery-loading.test.ts` + `self-check.js` 字符串断言。

## Decisions

| 决策 | 选择 |
|------|------|
| 会话存储 | **保留 sessionStorage**；文档改为「会话级持久化（关标签页失效），不用 localStorage」 |
| 异步标签 | **立即 201 + `waitUntil` 后台补标签**；列表可短暂空 tags，不强制前端轮询 |
| demo 叙事 | **删除错误文档**；不恢复空库 demo 占位 |
| 上传并发 | 固定常量 **3** |
| blob URL 上界 | 固定常量 **40**（LRU / 视口策略在 design 定） |

## Requirements

### R1. 缓存失效完整（B1）
抽取统一 purge 工具，覆盖 `/api/raw/:id`、`/api/thumb/:id`、当前 meta 的 `?v=` 变体。调用点：public→非 public、删除图片；与 collections 降可见性路径一致。

### R2. 文档与实现对齐（A1/A2）
README / CLAUDE 与 sessionStorage 及 demo 现状一致；self-check 增加可维护的一致性断言（或删掉会误导的检查）。

### R3. Token 版本吊销（C1）
可选 env `ADMIN_TOKEN_VERSION` 混入 HMAC 输入；缺省兼容现网。文档说明紧急吊销方式。

### R4. 索引/backfill 增量（B2）
backfill 优先增量 patch 索引 tags；失败再删索引触发 rebuild。README 简短记录 `scripts/rebuild-r2-index.mjs` 运维用途。

### R5. 异步 AI 标签（D1）
R2 + meta 写成功后立即 201（可 `tags: []`）；`waitUntil` 内 generateTags → 写 meta → patch index。AI 失败只打日志，上传仍成功。

### R6. 关键单测（F1）
`node:test` 覆盖：access 可见性/share、auth 过期/错签/version、cache purge URL 变体、gallery-loading 边界。`pnpm test` / `pnpm check` 纳入。

### R7. 私密缩略图内存上界（E4）
authenticated blob URL 数量 ≤ 40；超出释放最久未用；回滚滚动可再加载。public/share 直链不变。

### R8. 有限并发上传（D2）
多文件上传并发度 3；单文件进度独立；401 仍全局 logout。

## Acceptance Criteria

- [ ] AC1: public→private 后，匿名 raw/thumb（含旧 `?v=`）不可再拿到图片内容。
- [ ] AC2: 删除 public 图后，匿名 raw/thumb 不可再拿到图片内容。
- [ ] AC3: README + CLAUDE 中 token 存储与 demo 描述与代码一致；`pnpm check` 通过。
- [ ] AC4: 设置 `ADMIN_TOKEN_VERSION` 后旧 token 失效；未设置时旧行为可用。
- [ ] AC5: backfill 成功路径不强制全量 rebuild；tags 能反映到后续 list。
- [ ] AC6: AI 不可用时上传仍 201，图片可浏览；标签可后台补齐或保持空。
- [ ] AC7: `pnpm test` / `pnpm check` 覆盖 R6 所列关键模块。
- [ ] AC8: 大量私密缩略图滚动时 blob URL 有上界且可再加载。
- [ ] AC9: 多文件上传可同时多个 uploading，结果正确。

## Out of scope

- 多用户 / OAuth / D1 迁移实现
- G1 批量操作、搜索增强、热门标签 API、前端轮询 tags
- ESLint 全量、store 大拆分（非目标）
- P3 重命名 / EXIF / SEO / 视觉改版

## Notes

- 根文档 `OPTIMIZATION-PRD.md` 为总览；本任务只交付上表 8 项。
- Phase 2+（结构拆分、批量操作等）不在本任务。
