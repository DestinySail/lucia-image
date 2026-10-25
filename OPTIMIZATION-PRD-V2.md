# Lucia Image 优化报告 PRD · v2

| 字段 | 内容 |
|------|------|
| 文档类型 | 代码库审查结论 + 下一阶段升级迭代方案 |
| 版本 | v2.0 |
| 日期 | 2026-10-25 |
| 审查基线 | `main` @ `194e655`（审查时工作区干净） |
| 上一轮 | [`OPTIMIZATION-PRD.md`](./OPTIMIZATION-PRD.md) v1.0（2026-07-21）+ 任务 `07-21-phase01-optimization`、`07-22-picgo-upload-album-flow` |
| 线上 | **`https://bonvoyage.dpdns.org`**（2026-10-25 已实测可达，见 §1.5；仓库内 6 处仍写着旧域名 `lucia-image.pages.dev`，见 §6） |
| 审查方式 | 三路并行：后端/安全（含 handler 级实测复现）、前端架构（含 dist 产物实测）、工程化（含 `pnpm check` / 覆盖率 / 故障注入实测） |
| 产品定位 | 单用户 / 个人图床（Cloudflare Pages + R2 + Workers AI）—— v2 不改变该边界 |

---

## 0. 一句话结论

> **这个项目的"快乐路径"已经相当扎实，但"失败路径"几乎无人看守。**
> 上一轮把 P0 清单清完了，质量门禁也建起来了、跑得很快（`pnpm check` 4.25s），但门禁**不强制**（无 CI）、而且**会说谎**（把删除按钮的 `@click` 删掉，`pnpm test` 38/38 通过、`self-check` 全绿）。
> 同时，所有存储层写路径都是"读整份 → 改 → 写整份"，且**没有任何漂移检测和线上信号** —— 这意味着一旦一致性被破坏，系统会安静地一直错下去，只能靠管理员某天发现"怎么少了一张图"。

**线上核验（2026-10-25，见 §1.5）**：`https://bonvoyage.dpdns.org` 正常服务，共 **208 张图**，`functions/` 运行的就是 HEAD 版本。
其中 **3 个缺陷已在线上复现**：`?limit=abc` 返回空页 200、失效 cursor 回落首页、限流恒返回 401。另有 **3 处"线上与仓库"漂移**（生产域名未入库、`Vary: x-admin-token` 出处不明、`/assets` 缓存规则不在 `_headers`）。
同时**修正上一轮的一个误判**：v1 的 C2（share token 经 Referer 泄漏）在 `strict-origin-when-cross-origin` 下**不成立**，已降级。

因此 v2 的主题不是"再加功能"，而是三件事：

| 主题 | 含义 |
|------|------|
| **P1 让护栏说真话** | 门禁可信度本身成为验收项，用故障注入证明"改坏了会变红" |
| **P2 让失败路径可观测** | 索引漂移、标签失败、限流触发、缓存 purge 全部要有信号 |
| **P3 让结构能承载规模** | 契约层（共享类型 + 运行时校验）、条件写、可自愈重建 |

---

## 1. 现状评级

| 维度 | 评级 | 依据（详见 §3） |
|------|------|----------------|
| 鉴权与令牌 | **B+** | HMAC + 常量时间比较 + `ADMIN_TOKEN_VERSION` 吊销已实现；但密码直接作 HMAC key（可离线爆破）、无 `jti`、`DELETE /api/auth` 是空操作 |
| 访问控制（读判定） | **B** | `access.js` 三值模型正确、share token 64 hex 不可枚举、存哈希、可 rotate/revoke；但合集可见性**只在写入期维持**，读取端不复核 |
| 数据一致性 | **D+** | 全部写路径"读-改-写"无 CAS；重建会**静默丢项**；后台任务可**回滚可见性**；无漂移检测 |
| 缓存 | **C+** | purge 覆盖"无 query + 当前 `?v=`"；cache key 未规范化（任意 query 变体不可 purge）；**线上实测 CDN 层未缓存媒体（`cf-cache-status: DYNAMIC`）→ 跨 colo 泄漏风险未实现**，但"一年 immutable + 靠 `caches.default.delete` 撤销"两套语义自相矛盾 |
| 上传链路 | **B** | 异步 AI 标签（`waitUntil`）、批量 manifest、失败回滚、客户端并发 3 都已落地且质量好；但无 timeout/abort/重试，进度是"批次平均"冒充单张，全分辨率双解码有 OOM 风险 |
| 前端性能 | **D** | 入口 chunk 377.9KB（gzip 133.9KB）含管理端与 gsap；`dist/` 5.06MB 中 **96.6% 是 4.55MB 未优化背景图**；CSS 首行两条 Google Fonts `@import` 阻塞链 |
| 列表规模 | **C** | 几千张可用；匿名 GET 可触发全量重建（DoS 放大）；cursor 失效静默回落首页 |
| 工程质量 | **D+** | 38 个测试 + `vue-tsc` + self-check 全绿且快（4.25s）；但无 CI、无 lint、`functions/` 零类型检查、门禁存在假阴性 |
| 可观测性 | **F** | 全仓 `sentry|analytics|telemetry|metrics|trace|health` **0 命中**；错误只有 `console.error` |
| 文档与规范 | **C** | README 质量高；`CLAUDE.md` 有 8 处漂移；`.trellis/spec` 11 个文件中 **6 个是 "To fill"**（含 `quality-guidelines.md` 全文为空模板） |

**综合**：作为"个人自用图床"已超出预期；作为"可长期维护、可贡献的开源项目"，短板集中在**一致性保证**与**可观测性**，其次是**首屏体积**。

---

## 1.5 线上实测核验（`https://bonvoyage.dpdns.org`，2026-10-25）

> **方法说明**：实测经由本机出口代理完成（该环境 DNS 被拦截至 `198.18.0.0/15`，代理按 SNI 转发到真实主机）。
> **可信边界**：**响应体与状态码完全可信**；**响应头与绝对时延受代理缓存影响，量级可信、绝对值需复核**。下表中已逐条标注可信度。

### 1.5.1 线上基线（事实）

| 项 | 实测值 | 可信度 |
|----|--------|--------|
| 服务状态 | `GET /` → **200**，返回 Lucia Image SPA | 高 |
| 图库规模 | `GET /api/images` → `total: **208**`，全部 `visibility: public`，同属 1 个合集 | 高 |
| 聚合索引体积 | 列表响应 **535 B/张**（limit=24 → 12,745 B；limit=100 → 53,814 B） | 高 |
| API 契约 | `images / cursor / hasMore / total` 结构与代码一致；`thumbnailUrl` 含 `?v=` | 高 |
| 匿名访问控制 | `GET /api/collections` → **401**（正确，合集列表需管理员） | 高 |
| 不存在资源 | `/api/images/<bad>`、`/api/raw/<bad>` → **404 + `Cache-Control: no-store`** | 高 |
| 安全响应头（HTML） | 有 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: strict-origin-when-cross-origin`、`Permissions-Policy`；**无 CSP、无 HSTS** | 高（3 次请求一致） |
| `/assets/*` 缓存 | `Cache-Control: public, must-revalidate, max-age=**14400**`（**无 immutable**），即便文件名已带 hash | 中高（fresh MISS 观察到） |
| 媒体响应头 | `Cache-Control` / `cdn-cache-control: public, max-age=31536000, immutable`；`cf-cache-status: DYNAMIC` | 中（见 1.5.3） |
| 媒体时延 | `raw`（209 KB）≈ **0.95 s**；`thumb`（75 KB）≈ **0.6 s**；`/api/images`（12.7 KB）≈ **0.38 s**（均 3 次采样） | 低（含代理开销，仅取相对关系） |

### 1.5.2 在线上复现的缺陷（可信度高）

| 缺陷 | 线上复现结果 |
|------|--------------|
| **B-13** `limit` 非数字 → 空页 | `GET /api/images?limit=abc` → **200 `{"images":[],"cursor":null,"hasMore":false,"total":208}`** —— 有 208 张图却返回空页，`hasMore:false` 会让前端认为"到底了" |
| **B-15** cursor 失效 → 回落首页 | `GET /api/images?limit=2&cursor=00000000-...` → 返回的**第 1 条正是第 1 页的第 1 条**（`f0797e28-…`），`hasMore:true` → 无限滚动会重复插入首屏 |
| **B-8** 限流与密码错误不可区分 | 连续 7 次错误密码 → **全部 `401`，无 `429`、无 `Retry-After`**；外网无法区分"密码错"与"被限流" |
| **C4** 安全头不完整 | 首页**缺 `Content-Security-Policy` 与 `Strict-Transport-Security`** |
| **P3-16** 静态资源缺 immutable | `/assets/index-*.js` → `max-age=14400, must-revalidate` |
| `?share=` 语义 | 公开图带 `?share=deadbeef` → 仍 **200**（public 忽略 share，符合设计） |
| `?v=` 缓存键扩散 | 公开图带随机 `?v=<guid>` → **200**（每个变体都是独立 URL，确认缓存键空间不闭合） |

> **推论（重要）**：B-13 / B-15 / B-8 这三个缺陷**只存在于当前 HEAD 的实现**，却全部在线上复现 → **线上 `functions/` 就是 HEAD 版本**。因此本 PRD 的后端清单可直接作用于生产，不需要先做"线上代码考古"。

### 1.5.3 线上与仓库的差异（需用户确认）

| # | 差异 | 证据 | 风险 |
|---|------|------|------|
| **D-1** | **生产域名未入库**：线上 HTML `og:url` = `https://bonvoyage.dpdns.org`，线上 JS 含 `bonvoyage.dpdns.org`；而仓库 `index.html:10`、`README.md:12,26`、`CLAUDE.md:9,18,22` 共 **6 处**仍写 `https://lucia-image.pages.dev` | 线上 JS 377,918 B vs 本地构建 377,885 B，**仅差 33 B** 且差异正是域名串；本地 JS 含 `lucia-image.pages.dev`、不含新域名 | **下次 `pnpm deploy` 会把线上 `og:url` 回退成旧域名**，README 的"在线体验"链接指向一个非生产域名 |
| **D-2** | 线上媒体响应带 **`Vary: x-admin-token`**，但仓库 `functions/` 全文无 `Vary`（3 个分支均无） | 带 `?_cb=` 穿透代理后仍存在该头 | 若这是**未入库的线上热修**，下次部署会丢失这层"按身份隔离缓存"的保护（与 B-5 同族）。**若确认存在，必须先收回仓库** |
| **D-3** | `/assets/*` 的 `max-age=14400` 既非 Pages 默认（`0`）、也不在 `public/_headers`（只有 `/*` 四个安全头） | `public/_headers` 全文 5 行 | 可能是 Dashboard 侧 Cache Rule。需确认后写回 `_headers`，否则规则只存在于控制台 |

### 1.5.4 未能确证（留待真实网络复核）

| 项 | 现状 | 建议复核方式 |
|----|------|--------------|
| Cache API 是否生效 | 观察到 `Age`/`Last-Modified` 且一次 `cfOrigin;dur=58`（对比穿透请求 `131`），但 3 次连续 raw 请求耗时不降 | 真实浏览器 DevTools 看 `raw` 第二次是否明显更快；或 `wrangler tail` 看是否走到 R2 `get` |
| CDN 层是否参与媒体缓存 | 所有媒体响应 `cf-cache-status: DYNAMIC` → **边缘未缓存**；但 `Age` 头与 DYNAMIC 矛盾 | 真实网络连续 `curl -sI` 两次比对 `cf-cache-status` / `Age` |
| 绝对时延 | 0.38–0.95 s 含代理固定开销（约 0.3 s） | 真实网络重测；这才是 E1/E2 性能预算的基线 |

---

## 2. 上一轮（v1.0）落地核对

必须先确认"哪些已经做完了"，否则新一轮会重复劳动。

### 2.1 已闭环（有证据）

| v1 条目 | 状态 | 证据 |
|---------|------|------|
| P0-1 / A1 token 存储文档漂移 | ✅ | `README.md:45`、`CLAUDE.md:70`、`.trellis/spec/frontend/image-access-contract.md:27`；`scripts/self-check.js:194` 断言无 cookie |
| P0-4 删除图片不清理 Cache API | ✅ | `functions/api/images/[id].js:64-66` |
| P0-5 backfill 只删索引不增量更新 | ✅ | `functions/api/tags/backfill.js:72-81`，仅 patch 失败才删索引（`:90-92`） |
| P0-6 / C1 token 无法吊销 | ✅（但有新缺陷，见 §3 B-24） | `functions/_shared/auth.js:37-40` + `auth.test.js:30-40` |
| B1 统一 Cache 失效工具 | ✅ | `functions/_shared/cache.js:10-22` |
| D1 异步 AI 标签 | ✅ 后端 | `functions/api/images/index.js:120-136`（`waitUntil`）、`:142`（201 + `tagsWarning`） |
| D2 有限并发上传 | ✅ 部分 | `src/stores/images.ts:13`（`UPLOAD_BATCH_SIZE = 3`）+ `functions/api/images/index.js:26`（`MAX_UPLOAD_BATCH = 3`） |
| E1 列表接口契约 | ✅ | `functions/api/images/index.js:57-85` |
| E4 私密缩略图内存上界 | ✅ 且质量高 | `src/utils/gallery-loading.ts:19-21`（LRU 40 / 并发 6）+ 13 个单测 |
| F1 关键路径单测 | ✅ 基本 | 8 个模块有 `node:test`，38 例全绿 |
| G2 `hidden` 语义 | ✅ 文档层 | `CONTEXT.md:7-9` + `image-access-contract.md:37` |

### 2.2 仍未闭环

| v1 条目 | 状态 | 说明 |
|---------|------|------|
| C2 Share 链接 `Referrer-Policy` | ⚠️ **经线上核验后，原判断不成立** | `public/_headers` 的 `/*` 规则确实生效于 HTML 与 `/i/:id`（线上实测 `Referrer-Policy: strict-origin-when-cross-origin`）。该策略下**跨源请求只发送 origin，不发送 path 与 query → `?share=` token 不会泄漏给第三方**。媒体响应虽无该头，但媒体 URL 不承载敏感 query。**结论：v1 的 C2 降级为 P3**，真正缺的是 HTML 上的 CSP / HSTS（见 §1.5.2） |
| C3 限流返回 429 | ❌ | `functions/api/auth.js:15-16` 一律 401，无 `Retry-After` |
| F2 共享类型 | ❌ | `src/types.ts` 手写；`functions/` 全 JS 无类型；`ImageVisibility` 两边各写一份 |
| F3 Lint / 格式化 | ❌ | 无 `eslint.config.*` / `.prettierrc`；`prettier --check` 报 **62 文件**需改 |
| F4 self-check 分层 | ❌ | 单文件 46KB / 209 条 assert；失败只报第一条无聚合 |
| E5 路由级代码分割 | ❌ | `src/router.ts:2-3` 静态 import |
| P2-1 store 拆分 | ❌ | `src/stores/images.ts` 679 行 |
| A3 ADR | ⚠️ 过时 | `docs/adr/` 仍不存在；等价内容已由 `.trellis/spec/frontend/*-contract.md` 承担 → **本 PRD 建议正式废弃 A3**，改由 spec 承载 |
| P1-5 / E3 搜索与热门标签 | ❌ 产品局限 | 仍为前端聚合已加载页（`GalleryView.vue:76-89`） |

> **结论**：v1 的 Phase 0 / Phase 1 已基本完成，Phase 2 / Phase 3 完全未动。v2 不应重列 Phase 0/1 内容。

---

## 3. 本轮缺陷清单

严重度定义：**P0** = 数据/隐私可被静默破坏；**P1** = 可复现的功能或安全缺陷；**P2** = 一致性与可维护性；**P3** = 卫生问题。
所有条目均给出 `文件:行号`，标注「实测」的由审计员在内存 R2 替身 / 临时副本中实际复现。

### 3.1 P0（2 条）

| # | 位置 | 问题 | 影响 | 修复 |
|---|------|------|------|------|
| **B-1** | `functions/api/tags/backfill.js:34-35, :68` | 补标签用**循环开始时的 meta 快照**整体覆写 `meta/{id}.json`，中间隔着一次数秒的 Workers AI 调用。**实测**：管理员在补标签运行期间把图片 public→private 并 rotate 分享链接，backfill 写回 `visibility:"public"` 并**丢掉 `shareTokenHash`**；而索引只 patch 了 `tags`（`:73`），于是列表显示 private、`/api/raw/:id` 按 meta 判定 public → **匿名可读已私密化的图** | 隐私泄漏，且无任何报错 | ①只写 `tags`：写前重读最新 meta，比对 `visibility/collectionIds/hidden` 与快照是否仍一致，不一致则放弃并记日志；②或改用 R2 条件写 `put(key, body, { onlyIf: { etagMatches } })`；③AI 结果先落独立对象再合并 |
| **FE-1** | `src/assets/main.css:1165-1183, 1215, 1268` + `src/components/GalleryGrid.vue:159-199` | `.tile-overlay` 用 `opacity:0; pointer-events:none` 隐藏，但子元素 `.tile-hide` / `.tile-delete` 显式 `pointer-events:auto`，且无 `:focus-within` 揭示机制。**实测 CSS 已确认** | 触屏（无 hover）与键盘 Tab 会落到**完全不可见的"删除 / 隐藏 / 标签"按钮**上：卡片下缘误触直接弹出"删除这张图片？"确认框；键盘用户盲跳不可见控件（违反 WCAG 2.4.7 / 2.4.11） | 隐藏态把子元素也设 `pointer-events:none`，展开时才 `auto`；或 `visibility:hidden` + `@media (hover:hover)`；补 `.tile-shell:focus-within .tile-overlay { opacity:1 }` |

### 3.2 P1（12 条）

| # | 位置 | 问题 | 影响 | 修复 |
|---|------|------|------|------|
| **B-2** | `functions/_shared/meta-index.js:8, 69-71` + `functions/api/images/index.js:44-55` | 模块级 `buildPromise` **跨请求复用**：`commitIndexItems` 在索引失效时 `await rebuildIndex()`，可能拿到另一请求的在飞快照（不含本批新图），且因走 `if (!items)` 分支**不再合并写入**。**实测**：图 meta 已落盘、201 已返回，但索引永久不含该图 | 新上传的图"消失"，直到下次索引失效重建 | commit 在 rebuild 返回后仍执行一次 merge + `writeIndex`；或给 `rebuildIndex(env, { fresh: true })` 加旁路 |
| **B-3** | `functions/_shared/meta-index.js:79-88, 93` | rebuild 对单条 meta 读取异常 `catch { return null }` **静默丢弃**，随后写入"合法"索引（通过 `isImageIndex` 校验）→ `readIndex` 认为有效 → **不会自动再重建**。**实测**：一次瞬时 R2 500 → 该图从所有列表永久消失 | 永久缺图，只能人工跑脚本 | 任一失败即 `throw`（保留旧索引不写）；或写前断言 `items.length === keys.length`，不等则不写并 `console.error` |
| **B-4** | `functions/api/thumb/[id].js:42-43` | `transformedOriginal` 回源 URL 只有 `/api/raw/${meta.id}`，**丢掉 `?share=`**，且 `headers: request.headers` 原样转发全部客户端请求头。**实测**：分享者访问无缩略图的图 → 404 白屏 | 无缩略图的图无法分享（功能 404）；管理 token 被转发进内部子请求 | 回源 URL 补 `share`；headers 只传 `x-admin-token`，不要把 `cf-*` 等客户端头带入 |
| **B-5** | `functions/api/thumb/[id].js:45-54` | 回源带 `cf: { cacheEverything: true, cacheTtl: 31536000 }`，而 cache key 是无鉴权维度的 `/api/raw/:id`；请求头里若带 `x-admin-token`，raw 会返回 **200 私有原图** | 私有字节可能进入边缘缓存（同 URL 无身份维度） | 仅在 `isPublic` 时加 `cf.image` / `cacheEverything`；私有路径不带 `cf` 选项或 `cacheTtl: 0`。**需先实测**（见 §8） |
| **B-6** | `functions/api/images/[id].js:58-62` | DELETE 写索引**无 try/catch 补偿**，与 PATCH（`:157-162`）、upload（`:114-118`）、collections（`:148-153`）不一致 | 索引写失败 → 500，但 R2 三件对象已删 → 索引残留幽灵项：列表仍显示、点击 404、`total` 虚高 | 统一 `try { writeIndex } catch { delete(INDEX_KEY); throw }` |
| **B-7** | `functions/api/images/[id].js:152-164` | PATCH 时 `idx === -1`（索引缺该图）直接跳过，**不失效索引** | 索引漂移后改 visibility/合集不会修复漂移，图永久缺失（叠加 B-3 更常见） | `idx === -1` 时 `delete(INDEX_KEY)`；或统一走 `patchIndexItem` 并按其返回值处理 |
| **B-8** | `functions/api/auth.js:15-16` + `_shared/auth.js:12` | 限流命中与密码错误**同为 401**，无 `Retry-After`。**线上已复现**：连续 7 次错密码全部 401，无 429 | 用户与监控都无法区分"频繁"与"密码错"；无法告警暴力破解 | `authenticateAdmin` 返回 `{ ok, reason }`，rate-limited → `429` + `Retry-After: 60` |
| **B-9** | `functions/_shared/auth.js:76-85` | 限流非原子（注释已承认）+ **每次未认证尝试固定 1×PUT + ≤2×LIST(limit 1000)**；分钟边界可拿到约 10 次窗口 | 匿名可用 `/api/auth` 做 R2 读写放大器；对象永久累积（`CLAUDE.md:97` 声称的"1 天生命周期"**不在仓库内**） | 优先 Cloudflare Rate Limiting binding / DO；退一步改单对象计数 `auth-rate/{ipHash}.json`；补 lifecycle 部署命令 |
| **B-10** | `functions/api/raw/[id].js:20, 36`；`thumb/[id].js:20, 37, 71`；`cache.js:13-21` | Cache API 的 put/match 用**完整 `request.url`（含任意 query）**，purge 只删"无 query + 当前 `?v=`" | ①任意 `?v=随机` 产生**不可 purge** 的缓存条目；②匿名可对公开图造无限变体 → 每次 miss 回源 R2 并写缓存 → 缓存驱逐 + R2 读放大（成本 DoS） | 规范化 cache key（`?v=` 按白名单保留），put/match/purge 共用同一 helper |
| **B-12** | `functions/api/collections.js:90` + `functions/api/images/index.js:67-71` | **合集可见性只是"写入期不变式"**：读取端只看 `image.visibility`，从不复核其 `collectionIds` 指向的合集是否 public；也无自愈机制 | 任一不变式破裂点（B-1 / B-16 / B-19 / B-3）都会让"私密合集成员"对匿名可见 | 纵深防御：`rebuildIndex` 读入 `collections/_index.json` 后**按合集重算 visibility**，让漂移在重建时自愈 |
| **FE-2** | `src/stores/images.ts:139-206` + `src/views/GalleryView.vue:195-231` | `loadImages` **无 requestId、无 AbortController**：连点两个标签、或"搜索 + 切合集 + 刷新"叠加时多个 fetch 同时在飞，**后返回者无条件覆盖先返回者**，并把 `listDescriptor` / `nextCursor` 改写成旧查询的 | 列表内容与搜索框/合集下拉不一致；随后 append 用错误游标 → 混入另一筛选集数据；`canReuseGalleryList` 误判可复用 | store 内维护 `requestSeq` 或 AbortController 数组，只接受最新响应；把 `search` 提升进 store；append 请求使用**发起时快照**而非读 `this.*` |
| **FE-3** | `src/stores/images.ts:674-721` | 上传 XHR **无 timeout / 无取消 / 无重试**；`upload.onprogress` 把**批次百分比写给同批每一张** | 弱网挂起时 `uploading` 永久 true，唯一出路是刷新；进度条"三张同值"误导 | `xhr.timeout` + `ontimeout`；保存句柄提供取消；按 `file.size` 分摊计算单张进度；失败项可单独重试 |

### 3.3 P2（摘要 17 条）

**后端 / 一致性**
- **B-11**（线上实测后自 P1 **降级**）`raw/[id].js:30`、`thumb/[id].js:31, 65`、`cache.js:21`：响应声明 `cdn-cache-control: public, max-age=31536000, immutable`，但撤销只靠 `caches.default.delete`（仅当前 colo）。**线上 `cf-cache-status` 全为 `DYNAMIC`，CDN 层未缓存媒体 → 跨 colo 绕过 ACL 的风险未实现**。真正问题是契约自相矛盾（一年 immutable + 依赖 delete 撤销），且 `Age` 头与 DYNAMIC 并存、缓存归属不明。建议：彻底信任 Cache API 则**去掉 `cdn-cache-control`**；或走 CDN 则改短 TTL + 单 URL purge。
- **B-13** `images/index.js:59`：`parseInt("abc")` → NaN 贯穿 `Math.max/min` → `slice(0, NaN)` 返回**空页 200**。**线上已复现**：208 张图却返回 `{"images":[],"hasMore":false}`。
- **B-14** `images/index.js:70` + `image-projection.js:26-31`：`item.name.toLocaleLowerCase()` 无空值保护；`isImageIndex` 只校验 3 个字段。索引里缺 `name` 的条目 → `?search=` 抛 TypeError → 500，且索引"合法"不会重建（实测）。
- **B-15** `images/index.js:75-82`：cursor 指向不存在的 id 时**静默回落 0** → 客户端拿到第 1 页继续追加 → 重复项 + `hasMore` 恒 true（死循环）。**线上已复现**：`?cursor=00000000-…` 返回的首条正是第 1 页首条。
- **B-16** `images/[id].js:119`：`share:"rotate"` 只检查**已有** `meta.collectionIds`，不看同请求新增的 `updates.collectionIds` → 可产生"属公开合集 + unlisted + shareToken"的非法状态（实测）。
- **B-17** `images/[id].js:144-146`：只把 visibility 改成 `unlisted` 不触发 rotate → 留下**无 `shareTokenHash` 的 unlisted 死状态**，除管理员外无人可读（实测）。
- **B-18** `collections.js:102-121`：先逐张写成员 meta，**最后**才写合集索引；中途抛错无回滚 → public→private 部分失败时**残留 public 成员**（正是想私密化的图）。应先写 intent 再幂等写成员。
- **B-19** `collections.js:134-135`：删合集时对每个 key 都 `items?.find(...)` → **O(n²)**；5,000 图时约 2,500 万次比较 → 功能不可用。先建一次 Map。
- **B-20** `collections.js:84-100`：索引无效时**串行**逐条 GET 全部 meta → 大库改合集可见性必然超时。改分批并发（参照 `meta-index.js:74-90`）。
- **B-21** 索引全部"读整份→改→写整份"无 CAS（`meta-index.js:32-41` 等 4 处）→ 后台补标签 / 批量上传 / 合集变更并发互相覆盖。
- **B-22** 索引与单图 meta **无漂移检测**（无 revision / 生成时间 / 校验端点）→ B-3/B-7/B-21 的后果只能靠管理员察觉。建议 `writeIndex` 记录 `builtAt + count`，新增 admin-only `GET /api/images?verify=1`。
- **B-23** `images/index.js:284-291`：`fillTagsInBackground` 同样是"读最新→整体写回"，与管理员 PATCH 有窄窗口丢更新（B-1 同族）。
- **B-24** `_shared/auth.js:38`：`typeof env.ADMIN_TOKEN_VERSION === "string"` 才生效；若 `wrangler.toml` 写成 `ADMIN_TOKEN_VERSION = 1`（数字）→ **静默忽略**，紧急吊销失效且无提示。改 `String(...)` + 非字符串时 `console.warn` + 补测试。
- **B-25** `_shared/auth.js:21-22, :55-59`：HMAC 直接以 `ADMIN_PASSWORD` 为 key、payload 仅时间戳 → token 泄漏后可**离线字典爆破**密码。建议独立 `ADMIN_TOKEN_SECRET` 或 HKDF 派生，并加 `jti` 支持单点吊销。
- **B-26** `raw/[id].js:14-20`、`thumb/[id].js:14-20`：每个匿名媒体请求**先 R2 GET meta** 再查缓存，且全站除登录外无限流 → 公开图被刷即成本放大。meta 进短期缓存 + 对 `/api/raw|thumb` 加 Rate Limiting。
- **B-27** `images/index.js:203-215`：缩略图校验失败被当成**整张图失败**，而非降级为"无缩略图 + tagsWarning" → canvas 失败的图永远传不上（重试同样失败）。
- **B-28** `images/index.js:187-197`：`width/height` 仅 `Number(x) || null`，不校验整数/范围 → 客户端可传 `1e308` 进索引 → 前端按比例布局塌陷。
- **B-29** `images/index.js:90`：`await request.formData()` 在体积校验**之前**把整包读进内存（3×27MB ≈ 81MB），无 `content-length` 预检。
- **B-30** `_shared/tags.js:41-47` + `backfill.js:45, :53-57`：无缩略图的旧图补标签会把**整个原图（≤25MB）**读入并逐字符拼 base64（≈33MB 字符串）→ 极易触发 Worker 内存/CPU 上限，该图永远补不上。backfill 应跳过无 `thumbnailKey` 的图；base64 改分块并限输入 ≤2MB。
- **B-31** `images/index.js:187-191`：`clientId` 未限字符集 → 可含换行 → 日志注入。

**前端**
- **FE-4** `GalleryManager.vue:180, 281, 321, 357` + `images.ts:411-414`：管理端触发的重载**丢搜索词**（search 在视图、collection 在 store）→ 列表与搜索框不一致，`store.message` 仍写"共 N 张"。
- **FE-5** `images.ts:629-681`：同批 3 张并发**全分辨率解码**且每张 decode 两次（`getImageSize` 与 `createThumbnail` 各建一个 objectURL）；`toBlob("image/jpeg")` 未铺白底 → 手机端 3×50MP 直接 OOM；透明 PNG 缩略图变黑。建议 `createImageBitmap(file, { resizeWidth: 720, imageOrientation: "from-image" })` 一次解码 + 白底 + 像素上限。
- **FE-6** `GalleryView.vue:308-340` + `usePhotoSwipe.ts:112-127`：私密图灯箱直接 fetch 原图 blob（≤25MB）后 decode，**无像素上限、无加载指示** → 瞬时数百 MB 内存。
- **FE-7** `GalleryManager.vue:188-204, 448`：rotate 生成的**一次性明文分享链接**只活在组件内，Dialog 可被 Esc / 遮罩无提示关闭 → 关窗即永久丢失（后端只存 hash），图片已变 unlisted 却无可用链接。
- **FE-8** `images.ts:82-104, 399-410, 441-461, 530`：`login` / `loadCollections` / `collectionRequest` **无 try/catch**（断网 → unhandled rejection，UI 无反馈）；`deleteImage` 直接 `response.json()` → 非 JSON 抛错。
- **FE-9** `images.ts:195-202`：**append 失败完全静默**，`hasMore` 保持 true → 触底加载失败无提示、反复重试同一失败请求。
- **FE-10** `main.css:1-2` + `public/`（1.77MB / 1.64MB / 1.03MB 三张 JPG）：两条 Google Fonts `@import` 在样式表**首行** → CSS→CSS→字体串行阻塞链；1.64MB 星空图作全站 `background-attachment: fixed`；LCP 图无 WebP/AVIF/srcset。（**实测 dist 已确认**）
- **FE-11** `router.ts:2-3` + `vite.config.ts`（无 `build` 配置）：`AdminView` / `GalleryView` / `gsap` 全静态进单入口。**实测**入口 377.9KB（gzip 133.9KB）含 `"管理登录"`、`"暂无上传记录"`、`gsap`（70.7KB = 18.9%）；只有 PhotoSwipe 被拆出 58.9KB。
- **FE-12** `images.ts:499-509` + `GalleryManager.vue:307-315`：批量改标签/删图/移出合集为 **N 次串行** RTT，成功后还全量 `loadImages()`（重下 24 张私密缩略图）。
- **FE-13** `images.ts:172`：任何非 append 加载都 `releaseAuthenticatedThumbnails(旧列表)` → 每次刷新/搜索/切合集/从 `/admin` 返回都重下当前页全部私密缩略图（24 请求 + 24 次 blob 解码）。
- **FE-14** `main.css` 全库 **0 处 `:focus-visible`**；标签组 `role="toolbar"` 无方向键导航、无 `aria-pressed`。
- **FE-15** `AppToaster.vue:9`：live region 容器用 `v-if="toasts.length"` → 多数屏幕阅读器不播报"新建 live region 里已有内容"，toast 等于不可见。
- **FE-16** 复制功能**5 套实现**（`GalleryView.vue:381`、`GalleryManager.vue:208`、`ImageDetail.vue:17`、`CopyLinks.vue:21`、`usePhotoSwipe.ts:17`），仅 1 处带 toast。
- **FE-17** `@yeger/vue-masonry-wall` 未传 `keyMapper` → v-for key 是**元素下标**；`items` 引用变化即 `redraw(true)` 全量重建，`fillColumns` 对每张图 `await nextTick()` → 数百张后分页明显抖动。

### 3.4 P3（卫生，摘要）

`demo` / `color` / `ratio` 死字段（前端 10 处引用、后端 0 写入）；`backfillMissingTags` 无调用方；`store.selectedId` / `selectedImage` getter / `GalleryGrid` 的 `selectedId` prop 无人消费；`formatDate` 无引用；`AdminPanel.vue:5` 未用 `Progress`；`content-disposition` 中文名未用 RFC 5987；`DELETE /api/auth` 空操作；同一 PATCH 里两次读合集索引；`meta.name` 无长度上限；`links.ts` HTML 片段未转义文件名；`screenshots/` 15.3MB 进 git；`.git` 41.68MB。

---

## 4. 根因归纳（比缺陷清单更重要）

上面 40+ 条缺陷不是彼此独立的，可以收敛成 **5 个系统性根因**。v2 的迭代方案直接按根因组织，而不是按文件。

### R1 — 缺少契约层：字段靠约定，没有单一真相源

`src/types.ts` 手写 TS、`functions/` 全 JS 无类型、`projectImage()` 手写同名字段，两边靠人脑对齐。后果全部是"边界值"缺陷：`limit=NaN` 空页、`name` 缺失 500、tags 上限 20/30 前后端不一致、`demo` 幽灵字段、`width=1e308`。

> **不做契约层，这类 bug 会以每周一条的速度继续产生。**

### R2 — 把 R2 当数据库用，却没有 CAS 和事务

所有写路径都是"读整份 → 改 → 写整份"：单图 meta、聚合索引、合集索引，一处不漏。这是 **B-1（可见性回滚）、B-2/B-3（丢图）、B-18（级联半成品）、B-21（并发覆盖）、B-23** 的共同来源。
更关键的是：**R2 单图 meta 才是 ACL 的真源**（`access.js` 只读 meta），而不是索引 —— v1 的 PRD 只讨论了"索引 last-write-wins"，把风险等级判低了一档。

### R3 — 鉴权在函数内，缓存键在函数外

ACL 判定发生在 Function 里，但 cache key 用原始 URL、`cdn-cache-control: immutable` 一年、purge 只清当前 colo。三者拼起来是同一个问题的三个面：**"谁能看"这件事没有进入缓存键空间**。
（注：`raw`/`thumb` 已用 `isPublic` 门控是否查询缓存，这条基本防线是对的 —— 但 B-5 的内部回源和 B-11 的 CDN 层绕过了它。）

### R4 — 护栏的形态错了：用"字符串存在性"代替"行为正确性"

`scripts/self-check.js` 46KB / 209 条断言，其中 155 条是 `grid.includes("return 5")` 这类静态匹配。**实测**：把 `GalleryGrid.vue:185` 的 `@click.stop="emit('deleteImage', image)"` 删掉（删除按钮变纯装饰），`pnpm test` 38/38 通过、`self-check` 全绿、`pnpm check` 退出码 0。
反过来，**合法的重命名重构**（`createGalleryLoadGate` → `makeGalleryLoadGate`）会让 self-check 变红。
即：**该红的没红，不该红的红了** —— 这比没有护栏更危险，因为它提供了虚假的安全感。

### R5 — 没有观测面，一致性错误只能靠"用户发现"

全仓 `sentry|analytics|telemetry|metrics|trace|health` **0 命中**。索引写失败、标签生成失败、限流触发、缓存 purge 全部只有 `console.error`。结合 R2 的"安静地错下去"特性（写出的索引能通过 `isImageIndex` 校验 → 不会自动重建），现状是：

> **一旦一致性被破坏，系统会一直错，且没有任何信号。**

---

## 5. v2 升级迭代方案

### 5.1 主题与不变量

| 主题 | 不变量（可验证） |
|------|------------------|
| **P1 护栏说真话** | 故意改坏任意 5 个关键交互，门禁**必须**变红（5/5） |
| **P2 失败路径可观测** | 任一致性/标签/限流异常都能在 5 分钟内在某个面板被定位 |
| **P3 结构承载规模** | 任何写入不再"整体覆写"；任何漂移可在一次重建内自愈 |

**明确不做**（保持产品边界）：多用户 / OAuth、商业 CDN 计费、CMS / 社交功能、UI 视觉改版、即时 D1 迁移。

---

### Phase A — P0 止血（约 2–3 天）

| ID | 事项 | 验收 |
|----|------|------|
| A1 | **backfill 条件写**：只写 `tags`，写前重读比对 `visibility/collectionIds/hidden`（或 R2 `onlyIf.etagMatches`） | 复现脚本：补标签期间改 private + rotate → 结束后 meta 仍为 private、`shareTokenHash` 保留；新增单测覆盖 |
| A2 | **不可见破坏性按钮**：隐藏态子元素 `pointer-events:none`；补 `.tile-shell:focus-within` 揭示；触屏改为常驻半透明或长按 | 触摸卡片边缘不触发删除；键盘 Tab 不进入隐藏控件；新增 1 条组件测试 |
| A3 | **thumb 回源修复**：补 `?share=`；headers 只传 `x-admin-token`；私有路径不带 `cacheEverything` | 无缩略图的 unlisted 图在分享链接下能正常显示（新增行为测试） |
| A4 | **索引补偿统一**：DELETE 加 try/catch 补偿；PATCH `idx === -1` 时失效索引 | 人为让 `writeIndex` 抛错 → 索引被删、下次 list 自愈 |
| A5 | **`ADMIN_TOKEN_VERSION` 类型缺陷**：`String()` 转换 + 非字符串 warn + 测试 | `tokenPayload("1", { ADMIN_TOKEN_VERSION: 1 }) === "1.1"` |
| A6 | **域名入库**（D-1）：`index.html` + `README` ×2 + `CLAUDE.md` ×3 的旧域名改 `bonvoyage.dpdns.org`；`package.json` 的 `--project-name` 改用 `${env:CF_PAGES_PROJECT}` | 仓库内 `lucia-image.pages.dev` **0 命中**；重新构建后 `og:url` 与线上一致（不再回退） |
| A7 | **线上漂移收口**（D-2 / D-3）：确认 `Vary: x-admin-token` 与 `/assets/*` 的 `max-age=14400` 来自控制台还是未入库的代码；若来自控制台，写入 `public/_headers` | `public/_headers` 覆盖 `/assets/*` 的 `immutable`；`Vary` 有明确出处（代码或 `_headers` 之一），不依赖控制台人工配置 |

**出口标准**：A1–A7 每条都有"改坏会红"的回归测试；`pnpm check` 绿；重跑 §1.5.2 的 7 项线上探测**全部符合预期**（B-13/B-15 返回 400 而非空页、B-8 返回 429）。

---

### Phase B — 护栏真实化（约 3–5 天）★ 最高 ROI

| ID | 事项 | 验收 |
|----|------|------|
| B1 | **加 CI**（`.github/workflows/ci.yml`）：`install --frozen-lockfile` → `pnpm check` → `pnpm build`；开分支保护 required check | 门禁实测仅 4.25s，CI 成本≈0；故意推一个坏改动 → CI 红 |
| B2 | **`engines` / `packageManager`**：`node >=22.18`（`node --test *.test.ts` 依赖类型剥离）、`pnpm@12.11.2` | 用 Node 20 执行给出明确错误而非 `ERR_UNKNOWN_FILE_EXTENSION` |
| B3 | **测试发现自动化**：`"test": "node --test \"**/*.test.{js,ts}\""` | 新增 `functions/api/collections.test.js` 后自动被跑 |
| B4 | **self-check 分层**：①行为层（54 条，已覆盖 auth/access/collections/images/raw/thumb/backfill）迁成 `node:test` 套件；②静态层 155 条砍到 ~10 条"架构契约"（如"上传必须异步打标签""token 必须 sessionStorage"）；③禁止性断言（`!gallery.includes("requestAnimationFrame")`）改 ESLint `no-restricted-syntax` | self-check 从 46KB 降到 <10KB；失败信息带文件:行与期望值 diff |
| B5 | **补齐关键测试**（约 30 例）：store 的 `login/restoreSession/logout`、`loadImages(append)` 竞态与 401、`applyBatchResult` 部分失败；`usePhotoSwipe` 视觉排序抽纯函数后测试；`GalleryGrid` 删除/隐藏事件组件测试 | store 从"零测试"到核心 action 覆盖 |
| B6 | **变异抽检（v2 新增验收项）**：刻意改坏 5 处（删除按钮 `@click`、灯箱顺序、分页游标、share 校验、上传回滚），逐一确认门禁变红 | **5/5 变红**。这是 Phase B 的唯一硬指标 |

**出口标准**：§3.4 的假阴性场景全部变红；CI required check 生效。

> **为什么这是最高 ROI**：整套 v2 的其他工作都依赖"改坏了能被发现"。不先修门禁，后面每个 Phase 都在裸奔。

---

### Phase C — 数据一致性硬化（约 1 周）

| ID | 事项 | 对应缺陷 |
|----|------|----------|
| C1 | **rebuild 不静默丢项**：任一 meta 读失败即中止（保留旧索引），或写前断言 `count === keys.length` | B-3 |
| C2 | **commit 不复用陈旧快照**：`commitIndexItems` 在 rebuild 后仍 merge + 写；`buildPromise` 只服务 list 路径 | B-2 |
| C3 | **条件写 CAS**：R2 `onlyIf: { etagMatches }` + 冲突重试 3 次（**先验证 If-Match 在当前 compat date 可用**）；不可用则退化为"单写者队列 + revision 校验" | B-21, B-1, B-23 |
| C4 | **合集可见性读取期复核 + 自愈**：`rebuildIndex` 读 `collections/_index.json` 后按合集重算 `visibility` | B-12, B-18 |
| C5 | **漂移检测**：`writeIndex` 记 `builtAt + count`；新增 admin-only `GET /api/images?verify=1` 返回 `missing / extra / stale` | B-22 |
| C6 | **缓存键闭合**：`buildCacheKey(request, path, { version })` 统一 put/match/purge；`?v=` 白名单 | B-10 |
| C7 | **媒体缓存策略调整**：按 §8 实测结论决定是否下调 `cdn-cache-control` TTL | B-11, B-5 |
| C8 | **collection 批处理优化**：Map 化去 O(n²)、分批并发、响应返回"部分完成/剩余" | B-19, B-20 |

**出口标准**：人为制造 3 类漂移（丢 meta、错 visibility、索引缺项），系统能**检出**并在一次重建内**自愈**。

---

### Phase D — 运行可观测（约 3–4 天）

| ID | 事项 | 验收 |
|----|------|------|
| D1 | **`functions/_shared/log.js`**：`log({ level, event, requestId, id, ms, ... })` 单行 JSON | 所有 handler 改用；`tags.js:29` 的模型原文截断 |
| D2 | **Analytics Engine 事件**（或等价）：`upload` / `tag_fail` / `index_write_fail` / `purge` / `auth_rate_limited` / `share_read` | 5 类事件可在 dashboard 查询 |
| D3 | **`GET /api/health`**（admin）：返回 `{ indexCount, metaCount, drift, lastRebuildAt, tagsMissing }` | 一次调用看出系统是否健康 |
| D4 | **429 + `Retry-After`** + 前端"尝试过于频繁"文案 | B-8 |
| D5 | **限流实现上移**：Cloudflare Rate Limiting binding 或 DO 单对象计数；补 `auth-rate/` lifecycle 部署命令进 README | B-9 |

**出口标准**：做一次故障演练（关闭 AI binding → 上传 → 改可见性 → 制造索引漂移），全程能在面板上定位。

---

### Phase E — 体验与性能（约 1 周）

| ID | 事项 | 目标 |
|----|------|------|
| E1 | **首屏资产治理**：4.55MB JPG → WebP/AVIF + `srcset`（预计 <1MB）；字体自托管子集 + `font-display:swap`（去掉 CSS 首行 `@import`）；landing LCP 图 `fetchpriority="high"` | `dist/` 从 5.06MB → **<1.5MB** |
| E2 | **分包**：`router.ts` 懒加载；`WelcomeView` 内 `await import("gsap")`；`manualChunks`（vue 系 / photoswipe / reka-ui / gsap） | 入口 gzip **133.9KB → <85KB**；访客不下载管理端 |
| E3 | **`loadImages` 竞态**：`requestSeq` + AbortController；`search` 提升进 store；`append` 用发起时快照 | 5 个竞态场景（连点标签 / 搜索+切合集 / 刷新中切合集 / append 中搜索 / 删图后 append）全部稳定 |
| E4 | **分页稳定**：`mergeImagePage` 按 id 去重；cursor 失效返回 `400` 或 `hasMore:false`；append 失败提示 + 退避 | 不再出现重复卡片与死循环 |
| E5 | **上传链路**：`createImageBitmap` 单次解码 + 白底 + 像素上限；`xhr.timeout` / 取消 / 单张重试；真实单张进度 | 上传 3 张 50MP 不 OOM；弱网挂起 30s 后明确失败可重试 |
| E6 | **私密缩略图复用**：按 id 合并响应，只释放真正消失的条目 | 搜索/刷新不再重下 24 张 |
| E7 | **批量操作**：限并发 3–4；就地更新 `images` 而非全量重载 | 选 20 张完成时间显著下降 |
| E8 | **分享链接守卫**：关闭 Dialog 前二次确认；Escape 拦截 | 一次性链接不会被误关丢失 |
| E9 | **a11y 包**：全局 `:focus-visible`；`aria-pressed`；toast 容器常驻；`prefers-reduced-motion` 兜底；`useCopy()` 统一 5 处复制 | 键盘可完整操作；屏幕阅读器能播报 |

**出口标准**：Lighthouse 移动端 LCP < 2.5s（本地 Lighthouse 或 WebPageTest）；`dist` 与 entry gzip 达标。

---

### Phase F — 结构治理与技术债（可与 E 并行，约 1 周）

| ID | 事项 | 说明 |
|----|------|------|
| F1 | **store 拆分**：`auth.ts` / `images.ts`（list+search）/ `collections.ts` / `upload.ts` + `services/api.ts` | 679 行 → 4 个 <200 行模块；对外 API 不变（每步 `pnpm check`） |
| F2 | **共享类型**：`ImageItem` 落成 `functions/_shared/image-projection.js` 的 `@typedef`，前端 `import("../functions/_shared/image-projection.js").Image` 引用（零构建改动）；新增 `tsconfig.functions.json`（`allowJs + checkJs`，先非严格：实测 22 条错） | 改字段名只有一处定义；`ImageVisibility` 不再两份 |
| F3 | **ESLint + Prettier**：先 Prettier 一次落地 + `.git-blame-ignore-revs`（实测 62 文件，`--write` 后 self-check 仍通过）；ESLint flat config 分两步（先 `no-unused-vars` / `no-restricted-syntax` / vue3-recommended，再 `typescript-eslint`） | 存量噪声很低：`--noUnusedLocals` 仅 1 处违规 |
| F4 | **文档对齐**（见 §6） | `CLAUDE.md` 8 处漂移一次修完 |
| F5 | **死代码清理**：`demo` / `color` / `ratio`、`backfillMissingTags`、`store.selectedId` / `selectedImage` / `GalleryGrid.selectedId` prop、`formatDate`、未用 `Progress` | 减少"读代码以为有功能"的误导 |

---

### Phase G — 产品能力升级（按需，v2 之后）

这一层才是"迭代"意义上的新增能力。按投入产出排序：

| ID | 方向 | 为什么值得做 | 前置依赖 |
|----|------|--------------|----------|
| G1 | **服务端热门标签 + `tag:` 精确语法** | 现在热门标签只反映"已加载页"，图多了就失真；这是每天都用的入口 | Phase C（服务端聚合需索引可靠） |
| G2 | **原图/衍生图分离 + EXIF 剥离** | 现在原图直出，含 GPS/机型等隐私元数据；且原图 25MB 直接给灯箱 | Phase E5 |
| G3 | **会话管理 + `jti` 吊销 + 操作审计** | 现在"登出"是空操作、token 泄漏只能改密码/改 version（全局失效）。多设备场景下是硬需求 | Phase A5, D5 |
| G4 | **合集级分享链接 + 链接有效期** | 现在只能单图分享；且 unlisted 链接永不过期 | Phase C4 |
| G5 | **备份与迁移**：R2 → 本地/其他 bucket 的导出脚本 + `meta` 导入 | "数据归自己"是产品承诺，但目前**没有导出路径**；备份只靠 CF 侧策略 | 无（成本 S/M） |
| G6 | **规模路线决策**：>5,000 观察 list P95；>10,000 立项 D1 迁移。**线上量化依据**：聚合索引 **535 B/张** → 208 张 = **111 KB**、2,000 张 = **1.04 MB**、5,000 张 = **2.6 MB**、10,000 张 = **5.2 MB**；而每次 `GET /api/images` 都要把**整份索引**从 R2 读进 Worker 再内存过滤。按 5 MB/次读计算，列表接口在万张规模下会先撞 R2 读放大与解析 CPU，而不是撞存储上限 | 先把 C5（漂移检测）做完，再谈迁移 —— 否则迁过去也是脏数据 | Phase C |
| G7 | **上传队列持久化（IndexedDB 断点续传）** | 大图批量上传中断后需从头再来 | Phase E5 |
| G8 | **公开库 SEO + OG 图**：`/i/:id` 的 meta / og:image | 分享出去的链接目前无预览卡片 | 无（成本 S） |

---

## 6. 文档与规范修订清单

| 位置 | 现状 | 修订 |
|------|------|------|
| `CLAUDE.md:22` | "本地分支是 `master`" | 实为 `main`（`git branch` 已确认） |
| `CLAUDE.md:29` | "monorepo，有 pnpm-workspace.yaml" | 单包；该文件实际用于 `allowBuilds` |
| `CLAUDE.md` API 表 | 漏 `PATCH /api/images/[id]`、整个 `/api/collections`（GET/POST/PATCH/DELETE）、`GET|DELETE /api/auth`；`GET /api/images` 描述为"列出所有" | 补全 6 个方法 + query/响应契约；说明 share token 走 `?share=` |
| `CLAUDE.md` R2 结构 | 只有 3 类 key | 补 `meta/_index.json`、`collections/_index.json`、`auth-rate/`，并注明 `_index.json` 是列表性能关键 |
| `CLAUDE.md` / `README.md` 标签数 | "3-8 个" vs "3–5 个" | 统一为"3–5 个，最多 8 个"（`tags.js:13` prompt + `:25,60,69` 上限） |
| `CLAUDE.md:18` | `pnpm check` 描述漏了 test | 补 "test + vue-tsc + self-check" |
| `README.md:47` | "均有对应的自动化检查" 措辞夸大 | 改为"由 `scripts/self-check.js` 覆盖"并加 caveat（§3.4 已证明会假阴性） |
| **`index.html:10`、`README.md:12,26`、`CLAUDE.md:9,18,22`（共 6 处）** | 全部写 `https://lucia-image.pages.dev`，**而真实域名是 `https://bonvoyage.dpdns.org`**（线上 `og:url` 已是新域名，见 D-1） | **P1**：一次改完 6 处；`package.json` 的 `--project-name` 与 README 的 `your-pages-project` 一并对齐。否则**下次 `pnpm deploy` 会把线上 `og:url` 回退**，README 的"在线体验"也指向非生产域名 |
| `README.md:107` vs `package.json:10` | `your-pages-project` vs 硬编码 `--project-name lucia-image` | `deploy` 参数化 `${env:CF_PAGES_PROJECT}` |
| `docs/agents/domain.md:5,9` | 指向 `docs/adr/` 与 `CONTEXT-MAP.md`，均不存在 | 建 ADR 目录，或删指引 |
| `.trellis/spec/frontend/index.md` | 11 个 spec 中 6 个 "To fill"，`quality-guidelines.md` 全文空模板 | **优先填 `quality-guidelines.md`**：把 v2 的门禁决策写成条款（门禁命令、新代码必须有测试、禁止提交 `wrangler.toml`/`dist`） |
| `OPTIMIZATION-PRD.md` | 无 issue 跟踪，部分已落地 | 转 GitHub Issues（仓库已有 `origin` + `docs/agents/issue-tracker.md`），标注已完成项 |
| 本 PRD §2.2 | — | **正式废弃 v1 的 A3（ADR）条目**，改由 `.trellis/spec/frontend/*-contract.md` 承载 |

---

## 7. 验收与度量

### 7.1 硬指标

| 指标 | 现状 | v2 目标 | 验证方式 |
|------|------|---------|----------|
| **线上可访问性** | ✅ `bonvoyage.dpdns.org` 200（2026-10-25 实测） | 保持 | 每次部署后冒烟 |
| **仓库与线上一致性** | ❌ 域名 6 处漂移（D-1）；`Vary`/`/assets` 缓存规则出处不明（D-2/D-3） | 0 处漂移 | 部署前后 `og:url` 比对；`_headers` 覆盖全部观察到的规则 |
| **线上缺陷复现** | B-13 空页 / B-15 重复首页 / B-8 恒 401 —— **3 项均在线上复现** | 3 项全部修复并可线上验证 | 用 §1.5.2 的 7 条探测脚本回归 |
| 门禁是否强制 | 无 CI | CI required check | 推坏改动 → 红 |
| **门禁可信度（变异检出率）** | 实测 **0/1**（删 `@click` 仍全绿） | **5/5** | 故意改坏 5 处逐一验证 |
| 自动化测试数 | 38 | ≥ 80（补 store / 灯箱 / 组件） | `pnpm test` |
| 入口 chunk gzip | 133.9KB | < 85KB | `pnpm build` |
| `dist/` 总体积 | 5.06MB（96.6% 图片） | **修正目标**：`dist/` 不含图片 < 600KB，且**单次访问传输** < 300KB（原"`dist/` <1.5MB"这个指标本身有问题：为兼容性保留 jpg 回退与多档 `srcset` 变体，会让 `dist/` 反而变大，但没有任何一次访问会下载全部） | `du dist` + DevTools Network || 一致性漂移检测 | 无 | `?verify=1` + `/api/health` | 人为制造 3 类漂移 |
| 可观测事件数 | 0 | ≥ 5 类事件 + 结构化日志 | **28 个事件 + `/api/health`**，见 §12.7 |
| P0 缺陷 | 2 | 0 | 回归测试 |
| P1 缺陷 | 12 | 0（或明确降级并记录） | 回归测试 |
| 文档漂移项 | 8+ | 0 | 逐条核对 |

### 7.2 每个 Phase 的 Definition of Done

1. `pnpm check` 绿，且**新增测试能证明"改坏了会红"**（不接受只有通过证明）
2. 涉及一致性/鉴权/缓存的改动：额外跑 share `?share=` 与 anonymous raw/thumb 冒烟
3. 文档与行为一致（含 `.trellis/spec`）
4. 无新增无用依赖；无 secret 提交

---

## 8. 待确认事项

### 8.1 已由线上实测解决（2026-10-25）

| # | 原待确认 | 结论 |
|---|----------|------|
| 1 | 线上是否可用 | ✅ **可用**。`https://bonvoyage.dpdns.org` → 200；此前的 `lucia-image.pages.dev` 410 是环境 DNS 拦截伪影。真实域名与仓库文档不一致（D-1） |
| 3 | `cdn-cache-control` 是否让 CDN 层参与缓存、绕过 ACL | ✅ **未参与**。媒体响应 `cf-cache-status: DYNAMIC` → 跨 colo 绕过风险**未实现**，B-11 降级为 P2。但保留"契约自相矛盾"的整改项 |

### 8.2 仍未确认（动工前需实测）

| # | 待确认 | 方法 | 阻塞 |
|---|--------|------|------|
| 2 | `cf.cacheEverything: true` 是否真把带 `private, no-store` 的私有原图写进边缘缓存 | 管理员打开一张**无缩略图**的私密图，随即 `curl -sI /api/raw/<id>` 看 `cf-cache-status` | B-5 |
| 4 | R2 Workers API `put(..., { onlyIf: { etagMatches } })` 在 `compatibility_date = 2026-07-02` 是否可用 | `wrangler pages dev` 打最小 handler 验证 If-Match 冲突返回 | C3 |
| 5 | 线上桶是否配置了 `auth-rate/` 生命周期规则 | `pnpm dlx wrangler r2 bucket lifecycle list <bucket>` | D5 |
| 6 | **D-2**：`Vary: x-admin-token` 出自哪里？仓库代码无、控制台不确定 | Cloudflare Dashboard → Rules → Cache Rules / Transform Rules 逐项核对；或 `wrangler tail` 看响应头是否由 Function 产生 | A7 |
| 7 | **D-3**：`/assets/*` 的 `max-age=14400` 出自哪里？`_headers` 无此规则 | 同上，核对 Dashboard 的 Cache Rule | A7 |
| 8 | **Cache API 生产是否生效** | 真实网络下对同一 `raw` URL 连测两次，第二次应显著更快；或 `wrangler tail` 观察是否仍走 R2 `get` | C6, B-26 |
| 9 | **产品确认**：线上 208 张图**全部为 public**，匿名可完整列举 | 若其中有本意仅为"链接可见"或"私密"的图，说明 visibility 设置与预期不符；请管理员过一遍 | 无（产品决策） |

---

## 9. 风险与取舍

| 风险 | 缓解 | 回滚 |
|------|------|------|
| 一次性 Prettier 格式化淹没 git blame | `.git-blame-ignore-revs`；单独一个 commit | revert 单 commit |
| 条件写 CAS 依赖 R2 If-Match，可能不可用 | 先做 §8-4 验证；不可用则退化为"单写者 + revision 校验" | 保留 `readIndex/writeIndex` 原签名 |
| store 拆分引入回归 | 拆分前先用 B5 测试覆盖；分 4 个 PR，每个 API 不变 | revert 单 PR |
| self-check 砍断言后漏检 | 先迁行为层到 node:test 并确认 CI 绿，再删静态层；保留 10 条架构契约 | 暂留旧脚本一版 |
| 首屏图改 WebP 后老浏览器退化 | `<picture>` + AVIF/WebP/JPG 回退 | 保留原 JPG 文件 |
| 缩短媒体 TTL 后带宽上升 | 线上实测 CDN 未缓存媒体（`cf-cache-status: DYNAMIC`），B-11 已降级 → 优先做"去掉 `cdn-cache-control` 的契约统一"，TTL 调整改为可选项 | 恢复 `immutable` |
| **部署回退线上未入库改动**（D-1/D-2） | **在 Phase A 先做 A6/A7**，把线上现状收回仓库后再动其他代码；部署前 `git status` 必须干净 | 用 Cloudflare Pages 控制台的部署历史回滚到上一版本 |

---

## 10. 建议执行顺序

### 如果只做两周（最高 ROI 闭环）

| 顺序 | 内容 | 理由 |
|------|------|------|
| 1 | **B1 CI**（约 30 分钟） | 锁死现有 4.25s 门禁，成本几乎为零 |
| 2 | **A1 backfill 条件写** | 唯一的"隐私可被静默破坏"路径 |
| 3 | **A6 域名入库 + A7 线上漂移收口** | **最紧急的"踩坑"项**：现在 `pnpm deploy` 会把线上 `og:url` 从 `bonvoyage.dpdns.org` 回退成旧域名；`Vary`/`/assets` 两条规则可能只活在控制台 |
| 4 | **B4 + B6 self-check 分层 + 变异抽检** | 让门禁说真话；这是后续一切的前提 |
| 5 | **A2 不可见删除按钮** | 唯一能把用户送到"永久删除"的误触路径 |
| 6 | **A3 / A4 / A5 + B-13 / B-15 线上缺陷止血** | 各 ≤ 半天；其中 B-13/B-15 已在线上复现，修完可直接线上回归 |
| 7 | **B5 store 核心测试** | 为 E3/E4/E5 铺路 |
| 8 | **E1 + E2 首屏治理** | 用户可感知的最大改善（5.06MB → <1.5MB，入口 gzip −36%） |
| 9 | **D1 + D3 最小可观测** | 让后续所有一致性工作"有效果可看" |

> **建议把 §1.5.2 的 7 条线上探测固化成 `scripts/smoke-live.mjs`**（只读 GET/POST 少量请求），部署后一条命令验证：空页 bug 已修、cursor 行为正确、限流返回 429、`?share=` 语义正确、404 语义正确、`og:url` 是新域名。这让"线上回归"从人工走查变成可重复步骤。

### 完整路线（按 Phase）

```
Phase A (2–3d)  P0 止血
    ↓
Phase B (3–5d)  护栏真实化  ← 硬指标：变异检出 5/5
    ↓
Phase C (1w)    一致性硬化  ← 依赖 B 才能验证"改坏了会红"
    ↓
Phase D (3–4d)  可观测
    ↓
Phase E (1w)    体验与性能   ← 可与 D 并行
    ↓
Phase F (1w)    结构治理     ← 可与 E 并行
    ↓
Phase G (按需)  产品能力升级
```

**关键依赖链**：`B → C`（没有可信门禁就无法保证一致性改动安全）、`B5 → E3/E4/E5`（没有 store 测试就无法放心重构分页与上传）、`C5 → G6`（没有漂移检测就不要迁 D1）、`A5/D5 → G3`（会话管理需要版本与限流先落地）。

---

## 11. 附录：关键文件地图

| 区域 | 路径 | 本轮问题数 |
|------|------|-----------|
| 鉴权 / 限流 | `functions/_shared/auth.js`、`functions/api/auth.js` | 5 |
| 访问控制 | `functions/_shared/access.js` | 0（设计正确） |
| 缓存 | `functions/_shared/cache.js`、`api/raw/[id].js`、`api/thumb/[id].js` | 5 |
| 聚合索引 | `functions/_shared/meta-index.js`、`image-projection.js` | 6 |
| 上传 / 标签 | `functions/api/images/index.js`、`_shared/tags.js`、`api/tags/backfill.js` | 8 |
| 单图 / 合集 | `functions/api/images/[id].js`、`api/collections.js` | 7 |
| 前端状态 | `src/stores/images.ts` | 6 |
| 图库视图 / 组件 | `src/views/GalleryView.vue`、`src/components/GalleryGrid.vue`、`GalleryManager.vue` | 6 |
| 灯箱 / 加载 | `src/composables/usePhotoSwipe.ts`、`src/utils/gallery-loading.ts` | 2 |
| 样式 / 资产 | `src/assets/main.css`、`public/*.jpg`、`src/router.ts`、`vite.config.ts` | 4 |
| 工程化 | `package.json`、`scripts/self-check.js`、`tsconfig.json`、缺 `CI`/`lint` | 8 |
| 文档 | `CLAUDE.md`、`README.md`、`.trellis/spec/` | 8 |

---

*本 PRD 基于 2026-10-25 的 `main` @ `194e655` 三路并行审查（后端/安全含 handler 级复现、前端含 dist 产物实测、工程化含门禁故障注入），并叠加同日对 `https://bonvoyage.dpdns.org` 的线上实测（§1.5）。所有缺陷均带 `文件:行号`；标注「实测」的已在隔离环境或线上复现。落地时建议按 §10 顺序，每个 Phase 独立 PR，并以 §7.2 作为合并门禁；部署后用 `scripts/smoke-live.mjs` 做线上回归（该脚本已随本轮交付）。*

---

## 12. 本轮交付记录（2026-10-25，Phase A + Phase B）

> 本节由实施轮次回填，避免"PRD 写完就没人跟踪"（对应 infra-auditor 的 P3 #18）。
> **范围**：§10「两周最高 ROI 闭环」的第 1–7 项 + Phase B 全部。Phase C/D/E/F/G 未动。

### 12.1 已交付

| ID | 内容 | 落点 | 状态 |
|----|------|------|------|
| A1 / B-1 | backfill 只写 tags：AI 调用前取 ACL 基准、写后重读比对 `visibility`/`collectionIds`/`hidden`，不一致则 `skipped` + `console.warn`，不再整体覆写陈旧快照 | `functions/api/tags/backfill.js` | ✅ 5 条回归测试 |
| A2 / FE-1 | 覆盖层隐藏态子按钮不可命中（删掉常驻 `pointer-events:auto`）、`:focus-within` 揭示、`@media (hover:none)` 常驻操作区、全局 `:focus-visible` 基线 | `src/assets/main.css` | ✅ 4 条不变量断言 |
| A3 / B-4 / B-5 | `thumb` 回源透传 `?share=`；只转发 `x-admin-token`（不再带 `cf-*` 等客户端头）；`cf.image`/`cacheEverything` 仅在 public 时启用，私密路径不碰 Cache API | `functions/api/thumb/[id].js` | ✅ 3 条回归测试 |
| A4 / B-6 / B-7 | DELETE 索引写失败 → `delete(INDEX_KEY)` 补偿；PATCH `idx === -1` → 失效索引让下次 list 自愈 | `functions/api/images/[id].js` | ✅ 4 条回归测试 |
| A5 / B-24 | `ADMIN_TOKEN_VERSION` 用 `String()` 归一（数字配置也生效）+ 非字符串一次性 warn | `functions/_shared/auth.js` | ✅ 2 条回归测试 |
| B-8 | 限流命中 → **429 + `Retry-After: 60`**；密码错 401；限流存储缺失 → `unavailable`（401，绝不误报 429） | `_shared/auth.js`、`api/auth.js` | ✅ 5 条回归测试 |
| B-13 | `limit` 非数字回退 24（不再 NaN 空页） | `functions/api/images/index.js` | ✅ 回归测试 |
| B-14 | `projectImage` 对 `name`/`uploadedAt` 强制转字符串 + `isImageIndex` 收紧；**同时消除了收紧后可能出现的"无限重建循环"** | `_shared/image-projection.js`、`api/images/index.js` | ✅ 5 条回归测试 |
| B-15 | 无效 `cursor` → **400 `Invalid cursor`**（不再静默回落首页） | `functions/api/images/index.js` | ✅ 2 条回归测试 |
| FE-9 | append 失败指数退避（2s/5s/12s）+ 3 次后暂停自动追加 + 中文提示，任一页成功即恢复 | `src/utils/gallery-append-retry.ts`、`images.ts`、`GalleryView.vue` | ✅ 6 条测试 |
| — | tags 前端校验与后端对齐（20 项 / 每项 30 字，按 code point）+ 错误码全面中文化 | `src/utils/tag-validation.ts`、`GalleryManager.vue`、`images.ts` | ✅ 7 条测试 |
| A6 | 域名入库：`index.html` + `README`×2 + `CLAUDE.md`×3 → `bonvoyage.dpdns.org`；`master`→`main`；`deploy` 参数化 | 见列 | ✅ 活跃文件 0 处旧域名 |
| A7 | `public/_headers` 新增 `/assets/*` → `immutable` | `public/_headers` | ⚠️ 部分（D-2 见 12.4） |
| B1 | **CI**：`.github/workflows/ci.yml`（`install --frozen-lockfile` → `pnpm check` → `pnpm build`，Node 24） | `.github/` | ✅ |
| B2 | `engines.node >= 22.18` + `packageManager: pnpm@12.11.2` | `package.json` | ✅ |
| B3 | 测试发现改 glob：`node --test "src/**/*.test.ts" "functions/**/*.test.js"` | `package.json` | ✅ |
| B6 | **变异抽检 7/7 全部被捕获**（见 12.2） | — | ✅ |
| — | `scripts/deploy.mjs`（部署项目名参数化）、`scripts/smoke-live.mjs`（只读线上冒烟 17 项） | `scripts/` | ✅ |
| — | 前端消费新契约：`400 Invalid cursor` → 标记 `listStale` + 中文提示（**不**自动重载首页，保留滚动位置）；`429` → 「登录尝试过于频繁，请 N 秒后再试。」且不清登录态；backfill 跳过批次也视为进展 | `src/utils/gallery-load-errors.ts`、`login-error.ts`、`tag-backfill.ts`、`images.ts` | ✅ 12 条测试 |
| — | 文档收口：`README`、`CLAUDE.md`、`image-access-contract.md`、`local-dev-config-contract.md` | 见列 | ✅ |

### 12.2 验证证据

| 项 | 结果 |
|----|------|
| `pnpm test` | **151 通过 / 0 失败**（基线 38 → 151；Phase C 末为 128） |
| `pnpm check` | **exit 0**（test + vue-tsc + self-check） |
| `pnpm build` | **exit 0**（入口 372.3KB，较基线 377.9KB 略降） |
| `pnpm install --frozen-lockfile` | **exit 0**（全程零新增运行时依赖） |
| `pnpm install --frozen-lockfile` | **exit 0**（CI 前置条件成立） |
| **变异抽检（B6）** | **10/10 全部变红**：Phase A/B 的 7 项 + Phase C 的 C1（重建静默丢项）、C4（合集可见性不自愈）、C6（缓存键不闭合） |
| 逐条回退验证（backend） | 15 red / 1 green；唯一 green 是 B-14 里冗余的纵深防御层（上游已归一，无法单独构造触发场景），已如实记录 |
| `pnpm smoke:live` 部署前基线 | 15/17，**失败项正是 B-13 与 B-15** —— 证明冒烟脚本能捕获待修缺陷；需真实部署后复跑才转绿 |

### 12.3 本轮同步修改的门禁断言

`scripts/self-check.js` 有 6 处断言被新契约"合法推翻"，全部改为语义/行为断言（而非放宽）。这同时修掉了 2 条假阴性来源：

1. `uploadedAt: meta.uploadedAt` 的字符串匹配 → **改为行为断言**：`projectImage({…})` 对缺失字段必须投影出 `""`（守住"不会无限重建"）。
2. `authenticateAdmin(...)` 恒真值 → `.ok` 解构。
3. 限流段同上 → `.ok` + 新增 `reason === "rate-limited"`。
4. 无 bucket 段 → 新增 `reason === "unavailable"`（429 不能误报）。
5. `metaGets === 12`（写死次数）→ `>= 12 && <= 24`（表达"游标不回扫 + 每图最多一次重读"的契约）。
6. `pointer-events: auto;` 弱断言 → 4 条覆盖层命中不变量；索引/列表 fixture 补 `name`/`uploadedAt`。

### 12.4 仍未完成

| 项 | 说明 |
|----|------|
| **D-2 `Vary: x-admin-token`** | 仓库 0 命中；`_headers` 只作用于静态资源、**不可能**收口 Functions 响应 → 只能改代码或确认是 Dashboard Transform Rule。**部署前先在控制台核对**，否则下次部署会静默丢失这层缓存隔离 |
| **D-3 `/assets/*` 4h 缓存** | 已写入 `_headers`；若线上仍是 `max-age=14400`，说明 Dashboard Cache Rule 优先级更高，需删除控制台侧规则 |
| Cache API 生产生效性 | 见 §8.2 #8（需真实网络复核） |
| thumb 非 public 的取舍 | A3 之后，非 public 且无缩略图的图**不再走 Image Resizing**（保留原尺寸），换取"私有字节不进入边缘缓存"。代价是这类图在网格里会下原图。建议 Phase C 用"服务端生成缩略图"或"私有专用 resize 路径"彻底解决 |
| Phase F / G | 未动（store 拆分、共享类型、ESLint/Prettier、产品能力）。Phase D、E 已在 §12.7 / §12.8 交付 |

### 12.6 Phase C 交付（数据一致性硬化，2026-10-25 第二轮）

**C3（R2 条件写 CAS）主动降级为"不做"**，理由是实测结论：`onlyIf` / `etagMatches` 在 wrangler 4.106 的打包类型与 miniflare 里**都不存在**（全仓 `node_modules` 0 命中）。也就是说本地无法验证、`pnpm dev:pages` 也会跑不通——**一个无法验证的"并发保证"比一个诚实的单写者假设更危险**。替代方案：用 C5 漂移检测让并发损坏**可被发现**，并把"单管理员单写者"写进契约。真正的 CAS 留到迁移 D1/DO 时一并解决。

| ID | 内容 | 落点 | 状态 |
|----|------|------|------|
| C1 | 重建**绝不静默丢项**：任一 meta 读/解析失败 → 中止重建、旧索引一个字节不改、`console.error` 带 key；list 路径退化为 **503** 而不是返回缺页列表 | `_shared/meta-index.js`、`api/images/index.js` | ✅ |
| C2 | commit **不复用陈旧快照**：抽出 `collectIndexItems`（只扫描不写索引）供 commit 使用，`settleIndexBuild` 后**无条件 merge 本批并写索引**；额外发现并修掉"前端 3 并发上传互相抹索引"（isolate 内 commit 串行化） | 同上 | ✅ |
| C4 | 合集可见性**在重建时自愈**：按 `collections/_index.json` 幂等重算成员 `visibility`（任一 private → private；全 public → public；合集索引缺失/损坏 → 保持原值并记日志），**先写 meta 再写索引**，零漂移时 0 次 meta 写 | `_shared/meta-index.js` | ✅ |
| C5 | **漂移检测**：`meta/_index.json` 仍是纯数组（向后兼容）+ 独立 `meta/_index.stamp.json { count, builtAt }`；新增 admin-only `GET /api/images?verify=1` 返回 `{ ok, indexCount, metaCount, missing, extra, stamp }`，**绝不触发重建**；非 admin 带 `verify=1` 按普通列表处理 | `_shared/meta-index.js`、`api/images/index.js` | ✅ |
| C6 | **缓存键闭合**：新增 `imageCacheKey(request, kind, id)`（`/api/<kind>/<id>`，清空 `search`/`hash`）→ 一图一 kind 一个条目，匿名无法再靠随机 `?v=` 制造不可 purge 的条目；`purgeImageCaches` 用同一键并保留删除旧的当前 `?v=` 变体 | `_shared/cache.js`、`api/raw/[id].js`、`api/thumb/[id].js` | ✅ |
| C7 | **移除自相矛盾的 `cdn-cache-control`**：线上实测 CDN 从未缓存媒体（`DYNAMIC`），该头只伪造了一层 purge 不到的第二缓存语义；保留浏览器侧 `Cache-Control` 不变 | `api/raw/[id].js`、`api/thumb/[id].js` | ✅ |
| C8 / B-18/19/20 | 合集：删除去 **O(n²)**（Map 化）；索引缺失时**分批并发**（20/批）扫描而非串行；可见性级联改为 **intent 先落盘 + `cascadePending` 标记 + 幂等成员写**，部分失败返回 500 且**保留合集**，重发同一请求即收敛 | `api/collections.js` | ✅ 8 条测试 |

**本轮修中的一个自身缺陷（由测试抓到）**：原始实现先更新内存索引、再落盘成员 meta。写失败时索引会"谎报"已清理，导致重试被索引预筛跳过、**永远修不回来**。已改为"先落盘、后改内存索引"。同时发现"级联只由 `visibility !== collection.visibility` 触发"会让失败重试不收敛（intent 落盘后两者已相等），因此引入 `cascadePending`。

**新增失败响应形态（唯一两处）**：`GET /api/images` 索引不可用 → `503 { error: "Image index unavailable" }`；合集级联/删除部分失败 → `500` + `updated`/`failed`。前端目前只会展示通用失败提示，i18n 属 Phase F 收口项。

**Phase C 未覆盖**：跨 isolate 的 last-write-wins（= C3，已降级，见上）；重建自愈后**不再 purge 缓存**（rebuild 手里没有 `request`；raw/thumb 是"先鉴权再查 Cache"，不会把私密字节发给匿名用户，但边缘条目会残留到 TTL）；`thumb` 回源的 `cf.cacheTtl` 属 B-5 既有设计，C7 未动它。

### 12.7 Phase D 交付（运行可观测，2026-10-26）

| ID | 内容 | 落点 |
|----|------|------|
| D1 | **结构化日志**：单行 JSON `{level, event, ts, ...fields}`；300 字符截断、`Error→{name,message}`、循环引用安全、**永不抛错**；`requestIdOf()` 取 `cf-ray`；可选 Analytics Engine 写点（无 binding 时静默跳过） | `_shared/log.js` |
| D2 | **28 条关键路径事件**：auth（含 `auth_rate_limited`）、upload（ok/failed/batch）、tag（ok/fail/raw_response）、index（`index_write_fail` 带 `kind` 区分 8 种写路径、`index_rebuild_aborted/skipped`、`index_visibility_healed`）、share（`share_read`/`denied`/`rotated`/`revoked`）、`purge`、collection 级联、backfill、health | 9 个 handler + 4 个 shared 模块 |
| D3 | **`GET /api/health`**：admin-only，非 admin **404**（不是 401，避免暴露端点存在）；**只读、绝不重建**；漂移定义抽出 `inspectIndexDrift()` 与 `?verify=1` **共用一份**；`tagsMissing` 索引缺失时返回 `null` 而非伪造 0 | `api/health.js`、`_shared/meta-index.js` |
| D4 | **日志卫生**：模型输出只记 `length` + 前 200 字符（错误消息同样截断）；`functions/` 里已无裸 `console.*`（只剩 `log.js` 一处写入点） | `_shared/tags.js` 等 |

**脱敏是 5 层 + 1 条测试，不是口头承诺**：①凭据根本不进字段；②不记录请求 URL 与请求头（`?share=` 在 URL 上）；③模型输出先截断；④`log()` 对任意字符串兜底截断、`Error` 只留 name/message；⑤字段名命中 `password/token/authorization/cookie/share/secret/signature/apiKey` 即替换为 `[redacted]`（嵌套同样生效）；⑥`observability.test.js` 真跑"登录 → 上传（AI 返回 4KB 垃圾）→ 分享读取"，逐行断言日志里不含密码/token/埋在第 1000 字符处的标记串。

### 12.8 Phase E 交付（首屏治理，2026-10-26）

| 指标 | 改前 | 改后 |
|------|------|------|
| 入口 chunk gzip | **132.1KB** | **1.2KB** |
| 首访 `/` 实际传输（gzip） | 148.0KB | **126.4KB（−14.6%）** |
| `dist/` 不含图片 | — | **513KB** |
| `dist/` 总计 | 5.06MB | **2.08MB**（图片 1.57MB，单次访问只取一档） |
| 独立 chunk | 仅 `photoswipe` | `vue` / `vueuse` / `reka-ui` / `gsap` / `photoswipe`（懒）/ `AdminView` / `GalleryManager` / `ConfirmActionDialog` / `GalleryView` |

- **字体**：`main.css` 首两条 Google Fonts `@import` 删除 → `index.html` 的 `preconnect ×2` + `<link rel="stylesheet"> ×2`，URL 逐字节一致，字体族/字重/Pacifico 全保留（**仍是 Google Fonts，未自托管**）。
- **图片**：4K 原图（`bg` 3840×2160 1.77MB / `starfield-bg` 1.64MB / `bg-mobile` 1.03MB）→ AVIF + WebP + 降采样 JPG 回退，`<picture>`/`srcset`/`image-set()` 三档。单次访问实际取一档：画廊背景 **1636KB→78KB**、落地页桌面 **1774KB→154KB**、移动 **1026KB→76KB**。`public/` 图片总量 4.44MB→1.57MB。质量校验 SSIM 0.987–0.998。4K 原图移到 `scripts/asset-originals/`（已 gitignore，不随仓库发布），可用 `scripts/generate-image-variants.py` 重新生成。
- **两处必须的偏离任务书**（均有实测依据）：①`output.manualChunks` 在 **Vite 8 / Rolldown** 下对象写法直接报错、函数写法会把 `@vue/runtime-core` 卷进 `reka-ui` chunk（32KB→142KB），改用 Rolldown 原生 `codeSplitting.groups`；②**刻意不给 `photoswipe` 分组** —— 整包分组会把动态核心提升到首屏（实测 +18,973 B gzip）。
- **额外一步**（超出清单、可回退）：`GalleryManager` / `ConfirmActionDialog` 改 `defineAsyncComponent`，把 reka-ui + tailwind-merge 移出匿名首屏（省 ~24KB gzip）。
- **`public/_headers`** 新增 `/*.avif`、`/*.webp`、`/bg.jpg`、`/bg-mobile.jpg`、`/starfield-bg.jpg` → `max-age=604800`。**不能 immutable**：根目录文件名不带内容 hash，换图需改名或部署后 purge。

### 12.5 部署提示

本轮改动**尚未部署**。此刻 `pnpm smoke:live` 仍会报 B-13/B-15 两项失败 —— 预期行为（线上仍是旧版本）。

```powershell
pnpm check          # 应为 exit 0
pnpm deploy         # 项目名：CF_PAGES_PROJECT → wrangler.toml name → lucia-image
pnpm smoke:live     # 部署后必须全绿，否则回滚
```

> 部署前请先在 Cloudflare 控制台确认 §12.4 的 D-2 / D-3 两项，避免覆盖控制台侧既有配置。

---

## 13. 目标达成核对（2026-10-26 收口）

本轮迭代目标为：**完成 Phase A + Phase B，随后按 §10 顺序推进 Phase C / D / E**。逐条核对结论如下（全部由代码检索与门禁实测确认，非叙述）：

| 目标项 | 状态 | 核对方式 |
|--------|------|----------|
| Phase A（P0 止血 + 线上已复现缺陷 + 域名/配置收口） | ✅ | A1–A7 + B-8 / B-13 / B-15 共 10 项代码特征逐一定位（`sameAcl` / `tile-shell:focus-within` / `searchParams.set("share")` / `delete(INDEX_KEY)` / `normalizeTokenVersion` / `bonvoyage.dpdns.org` / `immutable` / `429` / `DEFAULT_PAGE_SIZE` / `Invalid cursor`） |
| Phase B（CI / engines / 测试发现 / 关键回归 / 变异抽检） | ✅ | `.github/workflows/ci.yml` + `engines.node >=22.18` + `packageManager` + 测试 glob + `scripts/deploy.mjs` + `scripts/smoke-live.mjs`；**变异抽检 10/10 全部变红** |
| Phase C（数据一致性硬化） | ✅（C3 已降级，§12.6） | `entry.failed → return null` / `collectIndexItems` / `healCollectionVisibility` / `inspectIndexDrift` / `imageCacheKey` / raw+thumb 无 `cdn-cache-control` 响应头 |
| Phase D（运行可观测） | ✅ | `_shared/log.js`（`REDACTED_KEYS` 脱敏）+ 33 个事件 + `api/health.js`（复用 `inspectIndexDrift`） |
| Phase E（首屏治理） | ✅ | `router.ts` 懒加载 + `vite.config.ts` 的 `codeSplitting.groups` + `index.html` 的 `preconnect` + AVIF/WebP/回退三档图片 |

**门禁终态**：`pnpm test` **151 通过 / 0 失败**（基线 38）；`pnpm check` exit 0；`pnpm build` exit 0；`pnpm install --frozen-lockfile` exit 0。变更规模 **40 文件改动 / 2028 增 / 314 删**，另新增 38 个文件（其中 10 个测试套件）。

**明确不在本轮目标内、保持未做**：Phase F（store 拆分、前后端共享类型 + `checkJs`、ESLint/Prettier）、Phase G（服务端热门标签、EXIF 剥离、`jti` 会话吊销、合集分享、**备份导出**）、C3（R2 条件写 CAS，已论证降级）。

**部署前待人工确认**（仓库侧无法闭环）：D-2 `Vary: x-admin-token` 出处、D-3 `/assets/*` 缓存规则优先级；并在真实网络复核首访传输与 Cache API 生效性。

**建议的收尾动作**：`git add -A && git commit`（本轮 78 项改动全部未提交），然后按 §12.5 部署并跑 `pnpm smoke:live`。
