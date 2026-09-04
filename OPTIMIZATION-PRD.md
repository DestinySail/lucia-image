# Lucia Image 优化报告 PRD

| 字段 | 内容 |
|------|------|
| 文档类型 | 产品需求文档（含可执行优化路线） |
| 版本 | v1.0 |
| 日期 | 2026-07-21 |
| 范围 | 基于当前 `master` 代码库审查结论的可落地优化清单 |
| 线上 | https://lucia-image.pages.dev |
| 产品定位 | 单用户 / 个人免费图床（Cloudflare Pages + R2 + Workers AI） |

---

## 1. 背景与目标

### 1.1 当前状态（审查摘要）

Lucia Image 已是功能完整的个人图床：

- **前端**：Vue 3 + Pinia + PhotoSwipe + Masonry 瀑布流，支持分页加载、搜索、合集管理、可见性控制。
- **后端**：Cloudflare Pages Functions，R2 存原图/缩略图/元数据，聚合索引 `meta/_index.json` 支撑列表。
- **能力**：本地/URL 上传、AI 中文标签、private / public / unlisted 分享、合集可见性联动、登录限流。

整体工程质量偏高（鉴权常量时间比较、图片魔数校验、缓存策略、私密图 blob 预览、infinite scroll 防抖门闩等），但仍存在 **文档漂移、索引一致性、缓存失效、上传阻塞、测试面窄、扩展上限不清晰** 等问题。

### 1.2 优化目标

在不改变「个人单管理员图床」产品边界的前提下：

1. **正确性**：消除文档与实现不一致；修复缓存失效/索引更新等可复现缺陷。
2. **体验**：上传更快、列表更稳、私密图预览更省内存、管理操作更顺手。
3. **可维护性**：拆分过重模块、补关键路径测试、统一后端类型与校验。
4. **可扩展性**：明确 1 万张以内 / 以上的架构切换条件，并预留迁移路径。

### 1.3 非目标（本 PRD 不做）

- 多用户 / 多租户 / OAuth 登录
- 商业 CDN 计费与账单系统
- 完整 CMS / 相册社交功能
- 立刻迁移 D1 / Durable Object（仅定义触发条件与设计约束）
- 重写 UI 视觉体系

---

## 2. 现状架构（优化基线）

```
Browser (Vue SPA)
  ├─ GalleryView / AdminView
  ├─ Pinia images store
  └─ PhotoSwipe / Masonry / ImageMedia(auth blob)
           │
           ▼
Cloudflare Pages Functions
  ├─ /api/auth          密码 → 8h HMAC token
  ├─ /api/images        list(分页/搜索) + upload
  ├─ /api/images/:id    get / patch / delete
  ├─ /api/collections   CRUD + 可见性联动
  ├─ /api/tags/backfill 旧图补标签
  ├─ /api/raw/:id       原图（边缘缓存 public）
  └─ /api/thumb/:id     缩略图（缺省时 Image Resizing）
           │
           ▼
R2 IMAGE_BUCKET
  meta/{id}.json · meta/_index.json · images/ · thumbs/ · collections/ · auth-rate/
           │
           ▼
Workers AI  @cf/meta/llama-3.2-11b-vision-instruct
```

**已知设计上限（代码注释已声明）**：

- 聚合索引适合「几千张」；超过约 **1 万张** 应迁 D1。
- R2 无 CAS，索引 **last-write-wins**；并发写成为需求时迁 DO/D1。
- 登录限流基于 R2 list，非原子计数。

---

## 3. 问题清单（按优先级）

### P0 — 正确性 / 安全相关（应优先修）

| ID | 问题 | 证据 | 影响 |
|----|------|------|------|
| P0-1 | **文档与实现漂移：token 存储** | README / CLAUDE 写「仅内存、不用 localStorage」；实现用 `sessionStorage`（`lucia_admin_token`） | 安全预期错误；刷新可恢复会话但文档否认 |
| P0-2 | **文档与实现漂移：demo 数据** | CLAUDE 写「空列表展示内置 demo」；store 失败/空列表不再注入 demo | 新人按文档理解错误 |
| P0-3 | **缩略图缓存失效可能 miss** | `thumbnailUrl` 带 `?v=`，visibility 降级时 `caches.default.delete` 用无 query URL | 私密化后边缘仍可能命中旧 public 缓存 |
| P0-4 | **删除图片不清理 Cache API** | `DELETE /api/images/:id` 只删 R2，不 purge raw/thumb | 已删 public 图仍可能被 CDN 缓存命中 |
| P0-5 | **backfill 只删索引、不增量更新** | `tags/backfill.js` 成功后 `delete(INDEX_KEY)` | 下一次 list 触发全量 rebuild；高峰期延迟尖刺 |
| P0-6 | **Admin token 无法单点吊销** | token = `expiresAt.HMAC(password)`，无 jti / 版本号 | 泄漏后只能改密码全局失效 |

### P1 — 体验与性能

| ID | 问题 | 影响 |
|----|------|------|
| P1-1 | 上传链路串行：缩略图生成 → 上传 → **同步** AI 打标签才返回 | 单张上传体感慢；AI 失败拖累整次请求 |
| P1-2 | 多文件上传完全串行（`for...of await`） | 批量上传吞吐低 |
| P1-3 | 私密缩略图每张 `fetch + blob URL`，列表滚动时内存上升 | 大库管理时浏览器压力大 |
| P1-4 | `GET /api/images` 每次读完整索引再内存 filter/slice | 图量增大后 list/search 变慢 |
| P1-5 | 搜索仅 name/tags 子串；热门标签只基于「已加载页」 | 搜索不全、标签云偏差 |
| P1-6 | 路由静态 import `AdminView` / `GalleryView` | 首屏 JS 未做路由级拆分 |
| P1-7 | 上传默认 `visibility: private` 合理，但管理端缺少「上传后一键公开/入合集」快捷流 | 运营步骤多 |

### P2 — 可维护性 / 工程质量

| ID | 问题 | 影响 |
|----|------|------|
| P2-1 | `src/stores/images.ts` ~685 行，职责过多（auth/list/upload/collections/share） | 改一处易回归 |
| P2-2 | `GalleryView.vue` ~565 行、`GalleryManager.vue` ~489 行 | 视图层难测 |
| P2-3 | 自动化测试几乎只有 `gallery-loading.test.ts`；`self-check` 靠字符串断言 | 重构安全感低 |
| P2-4 | `functions/` 全 JS，无共享类型；前后端字段靠约定 | 契约漂移风险 |
| P2-5 | 无 ESLint / Prettier / CI 配置（至少未在 package scripts 暴露） | 风格与回归依赖人工 |
| P2-6 | `visibleImages` getter 恒等于 `images` | 死代码/误导 |
| P2-7 | 生产分支 `main` vs 本地 `master` 需 `--branch main` | 部署心智负担 |

### P3 — 产品增强（可选）

| ID | 方向 |
|----|------|
| P3-1 | 图片重命名 / 描述字段 |
| P3-2 | 批量删除、批量改标签（管理模式已有多选基础） |
| P3-3 | EXIF 剥离选项 |
| P3-4 | 自定义域名 / 直链域名说明 |
| P3-5 | 标签重新生成单张 API |
| P3-6 | 上传队列可取消、可重试 |
| P3-7 | 公开图库 SEO（OG 图、`/i/:id` meta） |

---

## 4. 用户与场景

| 角色 | 场景 | 成功标准 |
|------|------|----------|
| 站长（管理员） | 登录 → 批量上传 → 打标签/合集 → 设公开或分享链接 | 10 张图 5 分钟内完成；失败可重试 |
| 站长 | 管理私密库，滚动浏览上千张 | 滚动流畅，内存不失控 |
| 访客 | 看公开瀑布流 / 打开 unlisted 分享链接 | 无需登录；失效链接明确提示 |
| 维护者（开发） | 改 API 或 gallery 逻辑 | 有测试+自检；文档与代码一致 |

---

## 5. 需求明细（可执行）

> 每条需求含：**描述 / 验收标准 / 建议优先级 / 预估体量**。  
> 体量：S ≤ 0.5d，M ≈ 1–2d，L ≥ 3d。

---

### Epic A — 真相源对齐（文档 & 契约）

#### A1. 统一会话策略文档与实现

**需求**  
明确管理 token 存储策略，并三处对齐：实现、README、CLAUDE.md。

**推荐决策（二选一，PR 中锁定一种）**

| 方案 | 说明 | 推荐 |
|------|------|------|
| A | 保留 `sessionStorage`，文档改为「会话级持久化（关闭标签页失效），不用 localStorage」 | **推荐**（刷新不丢登录） |
| B | 去掉 sessionStorage，严格内存-only，刷新需重登 | 更「零落盘」但体验差 |

**验收**

- [ ] README「它解决什么」与 CLAUDE 状态管理段落与代码一致
- [ ] self-check 增加断言：文档关键字与 store 实现策略匹配（或改为代码注释单一真相源）
- [ ] 选定方案后，XSS 风险在 README 安全段落简要说明（token 可读范围）

**优先级**：P0 · **体量**：S

#### A2. 清理 demo 数据叙事

**需求**  
要么恢复「空库 demo 占位」，要么删除文档与 `ImageItem.demo` 相关死路径说明。

**推荐**：保持现网行为（空库显示空状态 / Welcome），删除 CLAUDE 中 demo 描述；保留 `demo` 字段仅当 Welcome/占位仍需要。

**验收**

- [ ] CLAUDE / README 不再声称「空列表展示内置 demo 图片」
- [ ] 若无任何代码路径写入 `demo: true`，在 types 标注 deprecated 或移除引用

**优先级**：P0 · **体量**：S

#### A3. 补 ADR：索引与可见性语义

**需求**  
在 `docs/adr/` 固化已实现决策，避免口头/注释漂移：

1. R2 聚合索引 last-write-wins
2. hidden ≠ visibility
3. 合集可见性约束成员可见性
4. public 才进 Cache API

**验收**

- [ ] 至少 1 篇 ADR 覆盖上述 4 点
- [ ] CONTEXT.md 链到该 ADR（可选）

**优先级**：P2 · **体量**：S

---

### Epic B — 缓存与数据一致性

#### B1. 统一 Cache 失效工具

**需求**  
抽取 `purgeImageCaches(request, id, { versions? })`，覆盖：

- `/api/raw/{id}`
- `/api/thumb/{id}`
- `/api/thumb/{id}?v=*`（至少删除当前 meta 上的 v，以及无 query 形式）

调用点：visibility public→非 public、delete 图片、（可选）替换缩略图。

**验收**

- [ ] 将 public 图改为 private 后，匿名 `GET /api/raw/:id` 与 `/api/thumb/:id`（含旧 `?v=`）均 404 或未授权，且 **边缘缓存不再返回 200 图**
- [ ] 删除 public 图后同上
- [ ] self-check 或集成测试覆盖 purge 调用存在

**优先级**：P0 · **体量**：M

#### B2. 索引更新原子性策略（个人站务实版）

**需求**  
在不引入 DO 的前提下降低索引损坏概率：

1. 所有写路径（upload / patch / delete / collection 批量 / backfill）统一走 `meta-index` 封装
2. backfill **增量 patch 索引项 tags**，失败再删索引触发 rebuild
3. rebuild 失败时保留旧索引（避免雪崩）——评估后决定；至少记录日志
4. `scripts/rebuild-r2-index.mjs` 写入 README「运维手册」一节

**验收**

- [ ] backfill 成功后不强制全量 rebuild（除非增量失败）
- [ ] 删除/更新 tags/visibility/collectionIds 后，下一次 list 无需 rebuild 即可反映
- [ ] 运维脚本使用方式写入 README

**优先级**：P0 · **体量**：M

#### B3. 删除与写失败补偿

**需求**

- 删除时：R2 对象删除与索引更新顺序固定；索引失败则删索引键触发 rebuild（与现 upload 策略一致）
- 上传部分成功回滚：已有；补充 **索引写入失败时不返回 201 误导** 或明确 `tagsWarning` 风格警告字段 `indexWarning`

**验收**

- [ ] 上传成功但索引失败时，客户端 message 可见警告，且后续 list 最终一致（rebuild）
- [ ] 删除失败有明确错误，不出现「UI 已删、R2 仍在」的静默状态（或提供刷新修复）

**优先级**：P1 · **体量**：S–M

---

### Epic C — 安全加固

#### C1. Token 版本号 / 吊销

**需求**  
在 `ADMIN_PASSWORD` 旁增加可选 `ADMIN_TOKEN_VERSION`（或把 version 混入 HMAC 输入）。改 version 可使全部旧 token 失效，无需改密码。

**验收**

- [ ] 旧 version 签发的 token `isAdmin` 为 false
- [ ] 文档说明如何紧急吊销
- [ ] 默认无 version 时行为与现网兼容

**优先级**：P0 · **体量**：S

#### C2. Share 链接防泄漏

**需求**

- unlisted 响应增加 `Referrer-Policy: no-referrer`（至少 raw/thumb/page）
- 前端分享复制提示「勿发到会记录 referrer 的站点」可选

**验收**

- [ ] `/api/raw/:id?share=` 与 thumb 响应头含 referrer-policy
- [ ] 分享页仍可用

**优先级**：P1 · **体量**：S

#### C3. 登录限流可观测

**需求**  
限流触发时返回 **429** + `Retry-After`，而非与密码错误同为 401（减少盲打与误导）。

**验收**

- [ ] 超限返回 429
- [ ] 前端展示「尝试过于频繁」
- [ ] 密码错误仍为 401

**优先级**：P1 · **体量**：S

#### C4. 安全响应头基线

**需求**  
API JSON 与 HTML 响应统一考虑：`X-Content-Type-Options`（已有）、`Referrer-Policy`、`Permissions-Policy` 最小集；评估 CSP（注意 PhotoSwipe / inline 风格）。

**验收**

- [ ] 关键 API 带 nosniff
- [ ] CSP 若启用，不破坏灯箱与上传

**优先级**：P2 · **体量**：M

---

### Epic D — 上传与 AI 体验

#### D1. 异步化 AI 标签（推荐核心体验）

**需求**  
上传 API 在 R2 写入成功后立即返回图片 meta（`tags: []` 可接受），AI 标签改为：

- **方案 D1-a（推荐）**：`waitUntil(generateTags + patch meta + patch index)`
- **方案 D1-b**：返回后客户端轮询 `/api/images/:id` 直到 tags 非空或 timeout

失败时保留空 tags，不导致上传 500。

**验收**

- [ ] 关闭 AI 或 AI 超时，上传仍 201 且图可浏览
- [ ] AI 成功后刷新列表可见 tags（或前端自动补丁）
- [ ] 上传耗时 P50 明显下降（相对同步 AI）

**优先级**：P1 · **体量**：M

#### D2. 有限并发上传

**需求**  
前端多文件上传并发度 2–3（可配置常量），进度条按文件独立。

**验收**

- [ ] 5 张图并行上传时同时有多个 `uploading`
- [ ] 单张 401 仍触发全局 logout
- [ ] 不打爆浏览器内存（大图缩略图仍先生成）

**优先级**：P1 · **体量**：M

#### D3. 上传后快捷整理

**需求**  
Admin 会话历史上传项支持：设公开 / 加入合集 / 复制链接（已有 CopyLinks 可复用）。

**验收**

- [ ] 不离开上传页完成「公开 + 复制」
- [ ] 失败有 toast

**优先级**：P2 · **体量**：M

#### D4. 单图重新打标签

**需求**  
`POST /api/images/:id/tags` 或 PATCH 动作 `retag`，管理端按钮触发。

**验收**

- [ ] 仅 admin
- [ ] 更新 meta + index
- [ ] 前端可从详情/管理入口调用

**优先级**：P3 · **体量**：M

---

### Epic E — 列表 / 搜索 / 图库体验

#### E1. 列表接口契约稳定化

**需求**  
固化 query：`limit` `cursor` `search` `collection`；响应：`images` `cursor` `hasMore` `total`。  
增加可选 `visibility=public|all`（admin）便于调试。

**验收**

- [ ] self-check / 类型定义前后端共享（见 F2）
- [ ] 未登录只能拿到 public

**优先级**：P1 · **体量**：S

#### E2. 搜索质量小步提升

**需求（不引入外部搜索引擎）**

1. 规范化大小写与全半角（已有 toLocaleLowerCase，可补 trim 多空格）
2. 支持 `tag:风景` 精确标签语法（可选）
3. 返回 `total` 对 filter 后计数（已有）— 前端搜索空态文案区分「无公开图」vs「无匹配」

**验收**

- [ ] `tag:xxx` 只匹配 tags 数组精确项（若实现）
- [ ] 空态文案正确

**优先级**：P2 · **体量**：S–M

#### E3. 热门标签基于服务端

**需求**  
可选 `GET /api/tags/popular?limit=12` 从索引聚合；未实现前文档说明「热门标签仅反映已加载图片」。

**验收**

- [ ] 实现或文档二选一完成
- [ ] 若实现，未登录仅统计 public

**优先级**：P2 · **体量**：M

#### E4. 私密缩略图内存治理

**需求**

- 视口外 blob URL LRU 释放（保留 N 张或按 Intersection 出视口 revoke）
- 或评估：对 private 图用 `fetch` + `blob` 短期 objectURL，离开卡片即释放（需防闪烁）

**验收**

- [ ] 连续滚动 200+ 私密缩略图，DevTools 中 blob URL 数量有上界
- [ ] 回滚滚动仍能再次加载
- [ ] 不回归 public 图直链路径

**优先级**：P1 · **体量**：M–L

#### E5. 路由级代码分割

**需求**  
`AdminView` / 重型管理组件动态 import；PhotoSwipe 可考虑仅 gallery 使用时加载（已在 composable）。

**验收**

- [ ] `pnpm build` 产物出现独立 admin chunk
- [ ] 首屏 gallery 不强制下载 admin 面板代码

**优先级**：P2 · **体量**：S

---

### Epic F — 工程化与测试

#### F1. 关键路径单测 / 契约测

**最低集**

| 模块 | 用例 |
|------|------|
| `access.js` | public/private/unlisted + share token |
| `auth.js` | token 过期、错误签名、version |
| `gallery-loading.ts` | 已有；补 merge 边界 |
| `meta-index` | read 坏 JSON → null；rebuild 排除 `_index` |
| purge helper | URL 变体 |

**验收**

- [ ] `pnpm test` 覆盖上述模块（可用 `node:test` 延续现风格）
- [ ] CI 或 `pnpm check` 纳入

**优先级**：P1 · **体量**：M

#### F2. 共享类型与 API 校验

**需求**  
`types` 单一来源：前端 `src/types.ts` 与 functions 通过：

- 复制生成脚本，或
- 轻量 `shared/` 包（workspace 已有 monorepo 形态）

至少共享：`ImageItem` 公共字段、`ImageVisibility`、list 响应类型。

**验收**

- [ ] 修改字段名时前后端同一处定义
- [ ] build/check 能发现明显不匹配（类型层）

**优先级**：P2 · **体量**：M–L

#### F3. Lint 与格式化

**需求**  
引入 ESLint（flat config）+ 基础 vue/ts 规则；`pnpm lint` 脚本。不做大规模格式化大爆炸：可先 `lint` 新改文件。

**验收**

- [ ] `pnpm lint` 可运行
- [ ] CI/本地 check 可选接入

**优先级**：P2 · **体量**：S–M

#### F4. self-check 分层

**需求**  
将 self-check 分为：`ui` / `security` / `api-contract`，失败信息带文件提示；减少「一个大字符串 includes」。

**验收**

- [ ] 单文件断言失败时输出明确路径
- [ ] 与 A1/A2 文档断言协同

**优先级**：P2 · **体量**：M

---

### Epic G — 管理功能补全

#### G1. 批量操作闭环

**需求**  
管理多选已有：补齐

- 批量删除（确认对话框）
- 批量改可见性（受合集约束时给出清晰错误）
- 批量加入/移出合集

**验收**

- [ ] 选中 0 张时批量按钮 disabled
- [ ] 部分失败汇总 message
- [ ] 与 `updateImagesSequential` 行为一致或升级为有限并发

**优先级**：P2 · **体量**：M

#### G2. 隐藏与公开列表的产品说明

**需求**  
UI tooltip / 帮助文案：隐藏只影响管理视图模糊，不改变访客可达性。避免用户以为「隐藏 = 私密」。

**验收**

- [ ] 管理界面可见说明
- [ ] 与 CONTEXT.md 一致

**优先级**：P1 · **体量**：S

---

### Epic H — 扩展性路线（设计约束，非立即实现）

#### H1. 规模触发器

| 指标 | 阈值 | 动作 |
|------|------|------|
| 图片数 | > 5,000 | 监控 list P95；禁止无索引 rebuild 同步阻塞 |
| 图片数 | > 10,000 | 启动 D1 索引迁移设计 |
| 并发管理员写 | > 1 写者 | 索引 CAS 或队列 |
| 搜索复杂度 | 需要分词/相关度 | 外置搜索或 D1 FTS |

#### H2. D1 迁移最小接口（预留）

未来 list/search 读 D1，R2 仅存二进制；`meta/_index.json` 废弃。  
**本阶段只要求**：新功能不要再增加「必须全量扫 meta/」的 API。

**验收（设计）**

- [ ] 新 API 评审检查表包含「是否全量 list R2」
- [ ] ADR 记录触发器

**优先级**：P3 · **体量**：L（实现时）

---

## 6. 里程碑与交付节奏

### Phase 0 — 止血与对齐（约 1–2 天）

- A1 会话文档对齐
- A2 demo 叙事清理
- B1 缓存失效修复
- B2 backfill/索引增量
- C1 token version
- G2 隐藏语义文案

**出口标准**：public→private 与 delete 后缓存不可再匿名命中；文档不再误导。

### Phase 1 — 体验（约 3–5 天）

- D1 异步 AI 标签
- D2 有限并发上传
- E4 私密缩略图内存治理
- C2/C3 分享与限流
- F1 关键单测最低集

**出口标准**：批量上传体感提升；`pnpm check` 含新测。

### Phase 2 — 结构（约 1 周）

- F2 共享类型
- P2-1/P2-2 store 与 Gallery 拆分（auth store / upload service / gallery view model）
- E5 代码分割
- G1 批量操作
- F3 lint
- A3 ADR

**出口标准**：单文件 >500 行核心模块拆分完成；管理批量闭环。

### Phase 3 — 增强与规模（按需）

- E2/E3 搜索与热门标签
- D3/D4 上传整理与 retag
- P3 产品项
- H2 D1 方案

---

## 7. 模块拆分建议（Phase 2 参考）

```
src/stores/
  auth.ts          # login/logout/restore/token
  images.ts        # list/select/pagination/search
  collections.ts   # CRUD + activeCollection
  upload.ts        # files/urls/progress/sessionImages

src/services/
  api.ts           # fetch 封装、401 统一 logout 钩子
  image-upload.ts  # thumbnail/xhr

functions/_shared/
  cache.js         # purgeImageCaches
  json.js          # 统一 json() 响应
  meta-index.js    # 已有，扩展 patchItem
```

**约束**：拆分不得改变对外 API 与 UI 文案（除非本 PRD 明确要求）；每步可 `pnpm check`。

---

## 8. 验收总表（Definition of Done）

任一优化 PR 合并前：

1. `pnpm check` 通过  
2. 手动烟测：登录 → 上传 1 张 → 公开 → 匿名可开 → 改私密 → 匿名不可开 → 删除  
3. 若改缓存/鉴权：额外测 unlisted `?share=`  
4. 文档（README / CLAUDE / ADR）与行为一致  
5. 无新增无用依赖；无秘密提交  

---

## 9. 风险与回滚

| 风险 | 缓解 | 回滚 |
|------|------|------|
| 异步 AI 导致 tags 短暂为空 | UI 显示「识别中」；backfill 兜底 | 恢复同步 generateTags |
| 缓存 purge 不完整 | 多 URL 变体删除；必要时降 cache TTL | 临时对 thumb/raw `private, no-store` |
| sessionStorage XSS | 持续避免 `v-html` 用户内容；CSP 后续 | 改内存-only |
| 索引并发丢失更新 | 单管理员约定；关键写路径串行化文档 | 运维跑 rebuild 脚本 |
| 拆分 store 回归 | 分 PR；self-check + 手测清单 | revert 单 PR |

---

## 10. 成功指标

| 指标 | 基线（定性） | 目标 |
|------|--------------|------|
| 上传到可浏览（不含 AI） | 受 AI 同步拖累 | AI 失败也不阻塞 201 |
| public→private 缓存泄漏 | 可能存在 | 0 可复现泄漏 |
| 文档与实现冲突项 | ≥2（token/demo） | 0 |
| 自动化测试模块数 | 1 | ≥5 关键模块 |
| 私密库滚动 blob 数 | 近似已加载数 | 有固定上界（如 ≤40） |
| `pnpm check` | 已有 | 保持绿 + 覆盖新约束 |

---

## 11. 建议执行顺序（最小闭环）

若只做 **一周内最高 ROI**，按此顺序：

1. **B1** 缓存失效（正确性）  
2. **A1 + A2** 文档对齐（防误导）  
3. **C1** token version（安全）  
4. **B2** backfill/索引（稳定性）  
5. **D1** 异步标签（体验）  
6. **F1** 鉴权/访问单测（护栏）  
7. **E4** 私密缩略图内存（体验）  
8. **D2** 并发上传（体验）  

其余按 Phase 2/3 排期。

---

## 12. 附录：关键文件地图（审查范围）

| 区域 | 路径 |
|------|------|
| 列表/上传 API | `functions/api/images/index.js` |
| 单图/分享/删除 | `functions/api/images/[id].js` |
| 合集 | `functions/api/collections.js` |
| 鉴权 | `functions/_shared/auth.js`, `functions/api/auth.js` |
| 访问控制 | `functions/_shared/access.js` |
| 索引 | `functions/_shared/meta-index.js` |
| 标签 AI | `functions/_shared/tags.js`, `functions/api/tags/backfill.js` |
| 缓存读写 | `functions/api/raw/[id].js`, `functions/api/thumb/[id].js` |
| 前端状态 | `src/stores/images.ts` |
| 图库页 | `src/views/GalleryView.vue` |
| 瀑布流/媒体 | `src/components/GalleryGrid.vue`, `ImageMedia.vue` |
| 灯箱 | `src/composables/usePhotoSwipe.ts` |
| 自检 | `scripts/self-check.js` |

---

## 13. 开放问题（需产品拍板）

1. **会话存储**：sessionStorage（推荐）还是纯内存？  
2. **异步标签**：可接受「先上空 tags 后自动填」吗？  
3. **隐藏 public 图**：是否要在公开列表过滤 `hidden=true`？（当前语义：不过滤）  
4. **1 万张以后**：是否计划继续个人站规模，还是预研 D1？  
5. **是否需要** 图片重命名 / EXIF 剥离（P3）进入近季度？

---

*本 PRD 来自 2026-07-21 代码库静态审查，不替代线上性能 profiling。落地时建议每个 Epic 拆独立 PR，并按第 8 节 DoD 验收。*
