# 画廊优化与整改方案

> 调研日期：2026-12-24｜基准提交：`main` @ `b7c3ad2`（2026-12-01）｜参考对象：[oshiastra.com/en/lucielle/gallery/](https://oshiastra.com/en/lucielle/gallery/)
> 方法：对参考站点做正常 HTTP 抓取（HTML、RSC payload、JS chunk、CSS 与图片 Range 探测）并做静态分析；对 `lucia-image` 逐文件静态阅读。本文所有性能收益均为代码推断，未做浏览器动态实测。本文档只给出方案，不包含代码改动。

---

## 1. 核心结论与现状对比

**结论先行：借鉴 oshiastra 的局部做法，不照搬它的技术架构。**

oshiastra 的页面首屏 JS + CSS + HTML 实测约 **775 KB（压缩后）**（30 个 JS chunk 485 KB + 11 个 CSS 274 KB + HTML 33 KB），每次请求动态渲染且禁止缓存；lucia-image 首访约 **126 KB gzip**，体量轻一个量级。参考站真正值得吸收的是图片加载分层与细节体验，而不是整栈替换。

| 维度 | oshiastra（参考站） | lucia-image（现状） |
| --- | --- | --- |
| 技术栈 | Next.js 16.4.5 App Router（RSC/SSR）+ React 19 canary + Tailwind v4 + Base UI + GSAP | Vue 3.5 + Vite 8 + Pinia + Tailwind 4 + reka-ui + PhotoSwipe + `@yeger/vue-masonry-wall` |
| 渲染与缓存 | 每请求 SSR/RSC，`private, no-store`；首包 HTML 解压约 489 KB（全量数据内嵌） | Vite SPA + Pages Functions；`/api/images` 游标分页，R2 索引单次读取；`/api/thumb`、`/api/raw` 走 Cache API + `immutable, 31536000` |
| 图片资源分层 | 列表缩略 `src`（WebP）/ 灯箱 `large`（WebP，约 1000px 级）/ 下载 `original`（原图） | 列表缩略图（浏览器生成 720px JPEG q0.78）与 `/api/raw` 原图两档；灯箱直接拉原图（上限 25 MB） |
| 图片加载 | 卡片前 `2 × 列数` 张 `eager`、其余 `lazy`；灯箱先显示缩略图再加载 `large` | 卡片全部 `loading="lazy"`；灯箱直接用原图，缩略图作为 `msrc` |
| 灯箱能力 | Dialog + 单 `<img>`，无缩放/拖拽/手势 | PhotoSwipe：`wheelToZoom` 缩放、缩略图→大图展开动画、键盘/焦点、工具栏（分享/下载/多格式复制） |
| 无障碍/动效 | 大量 ARIA 语义，JS 平滑滚动在 `prefers-reduced-motion` 下改 `auto` | 有 `:focus-within` 与 `(hover:none)` 兜底、CSS reduced-motion 规则；但 `scrollToTop()` 固定平滑滚动 |
| 风格取舍 | 局部做法可借鉴 | 保持零新依赖、小 diff；只吸收匹配"个人图床 + PhotoSwipe + R2 + Pages Functions"定位的做法 |

## 2. 优先级整改清单总览

| 编号 | 项目 | 优先级 | 涉及文件 | 预期收益 | 成本与风险 |
| --- | --- | --- | --- | --- | --- |
| P0-1 | 首屏图片 `eager` 分层 + 首图 `fetchpriority="high"` | P0 | `src/components/GalleryGrid.vue`、`src/components/ImageMedia.vue` | 首屏 LCP 图片提前发起请求（未实测，视网络约数百 ms） | 约 15 行；风险极低 |
| P0-2 | 灯箱改加载大图档 `large`，下载继续用原图 | P0 | 新增 `functions/api/large/[id].js`，改 `functions/_shared/{image-projection,cache}.js`、`src/types.ts`、`src/components/GalleryGrid.vue`、`src/composables/usePhotoSwipe.ts` | 点开灯箱从拉 5–20 MB 原图变为约 150–500 KB 的 1600px 大图（数量级估算，未实测），显著降低打开耗时、解码内存与移动流量 | 中：1 个 Function 约 60 行 + 投影/清理/类型/模板改动；需确认 `cf.image` 配额，动图需回源，`purge` 必须覆盖 `large`，`scripts/self-check.js` 需同步 |
| P0-3 | `scrollToTop()` 尊重 `prefers-reduced-motion` | P0 | `src/views/GalleryView.vue` | 无障碍一致性（WCAG 2.3.3），减少前庭敏感用户不适 | 约 2 行；零风险 |
| P0-4 | 瀑布流列宽重算防抖 / rAF 节流 | P0 | `src/components/GalleryGrid.vue` | 拖动窗口、移动端地址栏伸缩时减少重排与卡顿 | 约 10 余行；风险低 |
| P1-1 | 缩略图优先编码 WebP（JPEG 回退） | P1 | `src/stores/images.ts`、`functions/api/images/index.js`、相关测试 | 同画质体积约降 25–35%（未在项目样本实测），列表流量与 R2 占用下降 | 约 15 行 + 测试更新；旧图无需迁移，风险低 |
| P1-2 | 灯箱补元信息栏（名称/尺寸/体积/标签） | P1 | `src/composables/usePhotoSwipe.ts`、`src/components/GalleryGrid.vue`、`src/assets/main.css` | 灯箱内直接可读关键信息，体验对齐参考站 | 约 20–30 行；需注意 XSS 转义与移动端样式 |
| P1-3 | 卡片/灯箱 `draggable="false"` + PhotoSwipe `preload: [0,1]` | P1 | `src/components/ImageMedia.vue`、`src/composables/usePhotoSwipe.ts` | 避免拖拽触发原生拖影/链接拖动；翻页更顺 | 2 行；仅预取下一张公开大图，受保护邻居保持缩略图/占位符 |
| P1-4 | 灯箱轻量过渡/渐进显示（现有能力核对） | P1（核对项） | `src/composables/usePhotoSwipe.ts`、`src/components/ImageMedia.vue` | 无新增收益，确认不重复下载缩略图即可 | **核对后无需改造** |
| P2-1 | 缩略图两档 `srcset` | P2 | 上传流程、meta、`ImageMedia.vue` | 移动端按 DPR/列宽取更小图 | 中等；P1-1 后视流量决定 |
| P2-2 | SPA 首屏静态骨架 | P2 | `index.html`、`src/assets/main.css` | 感知速度提升 | 低 |
| P2-3 | 画廊页进入动效（纯 CSS） | P2 | `src/assets/main.css` | 视觉体验 | 低；需与现有效果协调 |
| P2-4 | 搜索框标签联想（ARIA combobox） | P2 | `src/views/GalleryView.vue` | 搜索体验增强 | 中 |
| P2-5 | 灯箱侧栏式详情 | P2 | 产品取舍 | 信息密度提升 | 非技术短板，暂不做 |

---

## 3. 详细整改方案

### P0-1 首屏图片 `eager` 分层 + 首图 `fetchpriority="high"`

**问题现状**
- `src/components/ImageMedia.vue:95-107`：卡片 `<img>` 恒为 `loading="lazy"`，没有 `fetchpriority`。
- `src/components/GalleryGrid.vue:107`：MasonryWall 的默认 slot 只解构了 `{ item: image }`，拿不到索引。
- 结果：首屏第一排（LCP 候选）图片也要等浏览器懒加载判定后才发起请求。

**参考做法**
- oshiastra 卡片以前 `2 × 列数` 张为 `loading="eager"`，其余 `lazy`（`eagerCount = 2 * columnCount`）；它本身未使用 `fetchpriority`，首图 `fetchpriority="high"` 是本文补充的优化。

**具体改动**
1. `GalleryGrid.vue` 的 `#default="{ item: image }"` 改为 `#default="{ item: image, index }"`（`@yeger/vue-masonry-wall` 6.x 默认 slot 提供 `{ item, index }`，实现前请在已安装版本 README 中复核）。
2. 给 `ImageMedia` 传入 `:eager="index < columnCount * 2"` 与 `:fetch-priority="index === 0 ? 'high' : undefined"`。
3. `ImageMedia.vue` 新增 props `eager?: boolean`（默认 `false`）与 `fetchPriority?: "high" | "low" | "auto"`；渲染改为 `:loading="eager ? 'eager' : 'lazy'"` 与 `:fetchpriority="fetchPriority"`。受保护图不走 `<img>` 直连，无需处理。

**注意点与验收**
- `columnCount` 是 computed（2–5），窗口变化后 `eager` 数量随之变化即可，无需额外监听。
- 匿名访客首屏是 `WelcomeView` 落地页，已有的 `<picture>` + `srcset` + `fetchpriority="high"`（`WelcomeView.vue:338-355`）不受影响。
- 验收：首屏前 `2 × 列数` 张图片标签带 `loading="eager"`，第一张带 `fetchpriority="high"`，其余仍为 `lazy`；不引入新依赖。

---

### P0-2 灯箱改加载大图档 `large`（下载继续用原图）

**问题现状**
- `src/composables/usePhotoSwipe.ts:52`：`src = link.dataset.pswpSrc || link.href`，而 `GalleryGrid.vue:112` 的 `href = absoluteUrl(image.rawUrl)`，即灯箱直接请求 `/api/raw/<id>` 原图。
- 原图上限 25 MB（PNG/大图常见数 MB 到十余 MB）；列表缩略图为 720px JPEG，放大清晰度不足，用户只能靠拉原图。移动网络与低端机解码压力大。
- 代码已预留 `data-pswp-src`、`data-pswp-srcset` 读取口（`usePhotoSwipe.ts:52,56`），但 `GalleryGrid` 从未输出 `data-pswp-src`；`src/types.ts:3-24` 的 `ImageItem` 没有 `largeUrl`；`functions/_shared/image-projection.js:4-26` 只输出 `thumbnailUrl / rawUrl / pageUrl`。

**参考做法**
- oshiastra 把资源分成三层：列表缩略 `src` / 灯箱 `large`（约 1000px 级 WebP）/ 下载 `original`（原图）。灯箱打开时先用缩略图显示，同时 `new Image()` 预载 `large`，加载完再替换；下载按钮独立指 `original`。

**方案 A（推荐：零迁移、零上传改动，依赖 CF Image Resizing 按需生成）**
1. 新增 `functions/api/large/[id].js`，复用 `functions/api/raw/[id].js` 与 `functions/api/thumb/[id].js` 的鉴权 + Cache API 结构：
   - `canReadImage` 放在缓存查询之前，非公开图不进边缘缓存（沿用现有约定）；
   - 公开图先查 `imageCacheKey(request, "large", id)`；
   - 公开图：读取 `meta` 后，对 `image/jpeg`、`image/png`、`image/avif` 走 `fetch(rawUrl)` + `cf.image { width: 1600, quality: 82, format: "auto", fit: "scale-down" }`（与 `thumb/[id].js:61-77` 同款）；`image/gif` 与 `image/webp` **直接回源原图**——WebP 可能为动图，无法从 meta 可靠判断，宁可原样回源，避免动图被压成首帧丢帧；
   - 非公开图（`unlisted` 带 `share` token）：不套 `cf.image` 的缓存参数（`cacheEverything` 仅公开图使用），直接回源原图，沿用 `thumb` 的 `share` 透传逻辑；
   - `Cache-Control` 与 `raw` 一致：公开 `public, max-age=31536000, immutable`，非公开 `private, no-store`。
2. `functions/_shared/image-projection.js`：`projectImage` 增加 `largeUrl: /api/large/${id}`（可仅对非 GIF/WebP 输出，或全部输出由服务端回源兜底）。
3. `functions/_shared/cache.js:40-56`：`purgeImageCaches` 的 kinds 增加 `"large"`（`["raw", "thumb", "large"]`），否则可见性变更/删除后边缘缓存会残留旧大图，属于隐私事故风险。
4. 前端：
   - `src/types.ts` 增加 `largeUrl?: string`；
   - `GalleryGrid.vue` 给 `<a>` 增加 `:data-pswp-src="image.largeUrl ? absoluteUrl(image.largeUrl) : undefined"`，`usePhotoSwipe.ts:52` 读取逻辑无需改；
   - **必须**把 `usePhotoSwipe.ts:115` 的下载地址优先级切回原图：`link.dataset.rawUrl || link.dataset.pswpSrc || link.href`（当前是 `link.dataset.pswpSrc || link.dataset.rawUrl || link.href`），否则"下载原图"会下成大图；
   - `copyFormatAndToast`、分享按钮与 `ImageDetail.vue` 继续使用 `rawUrl`，不变。
5. 同步测试：`scripts/self-check.js` 对 `data-raw-url`、`preload` 等有字符串级断言（如 `:88`、`:102`、`:183`），改完后按需追加/更新断言；新增 `functions/api/large/[id].js` 的单测（参照 `raw`/`thumb` 的现有测试方式）。

**方案 B（若 `cf.image` 配额不可用）**
- 上传时在前端 `createThumbnail`（`src/stores/images.ts:718-747`）旁参数化再生成一档 1600–2000px 的 WebP，写入 R2 `large/{id}/{id}.webp`，meta 记 `largeKey / largeSize / largeWidth / largeHeight`。
- `/api/large/[id]` 直接读 R2；`largeKey` 缺失时回退到 `raw`（存量图天然兼容，需要时再通过 backfill 补生成）。
- 代价：上传耗时/内存与 R2 存储增加，存量图不会自动拥有大图档。

**注意点与前置确认**
- 先确认 Cloudflare 账户 `cf.image` 的套餐与配额（现有 `/api/thumb` 在无缩略图时已使用同能力，但需确认大图档带来的额外转换次数在配额内；`format: "auto"` 会按 `Accept` 输出 AVIF/WebP）。
- 动图丢帧防护：`gif` 与 `webp` 一律原样回源；若后续能从 meta 区分静态/动态 WebP，再放开。
- 验收：公开 JPEG/PNG 打开灯箱请求 `/api/large/<id>` 且返回约 1600px 宽度；GIF 返回原图且动画正常；"下载原图"按钮仍指向 `/api/raw/<id>`；变更可见性或删除后 `large` 缓存被清理；`pnpm test` 与 `scripts/self-check.js` 通过。

---

### P0-3 `scrollToTop()` 尊重 `prefers-reduced-motion`

**问题现状**
- `src/views/GalleryView.vue:423-426`：`scrollTo({ top: 0, behavior: "smooth" })` 无条件平滑滚动。
- `src/assets/main.css:2398-2417` 的 reduced-motion 规则只覆盖 CSS transition/animation，不管 JS 平滑滚动。

**参考做法**
- oshiastra 所有 JS 平滑滚动与导航都通过 `matchMedia("(prefers-reduced-motion: reduce)").matches` 切换为 `behavior: "auto"`；GSAP 动画在 reduced-motion 下直接跳过。

**具体改动**
```ts
function scrollToTop() {
  scrollingDown.value = false;
  const reduced = typeof window !== "undefined"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  galleryBody.value?.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
}
```
可抽成 `src/utils` 下的小函数（如 `scrollBehavior()`）供其他 JS 平滑滚动复用。

**验收**：系统开启"减弱动态效果"后点击回到顶部为瞬时跳转，否则保持平滑滚动。

---

### P0-4 瀑布流列宽重算防抖 / rAF 节流

**问题现状**
- `src/components/GalleryGrid.vue:63-65,90-91`：`window.addEventListener("resize", updateViewportWidth)`，每个 resize 事件都直接写 `viewportWidth`，进而重算 `columnCount / columnWidth` 触发 MasonryWall 重排。

**参考做法**
- oshiastra 用 `ResizeObserver` 监听容器，回调 350ms 尾部防抖 + `flushSync` 更新，宽度差 ≤10px 忽略重排。

**具体改动**
- 保留 `window.resize` 或改为 `ResizeObserver` 观察 `#gallery-grid`；回调里用 `requestAnimationFrame` 合并（或约 150ms 尾部防抖）后再调用 `updateViewportWidth()`。
- 在 `updateViewportWidth` 中计算新旧宽度差，`≤10px` 直接 return，不写入 `viewportWidth`。
- 组件卸载时清理监听/observer。

**注意点与验收**
- `columnCount` 初始值来自 `window.innerWidth`（`GalleryGrid.vue:32`），需保持一致，避免首帧列数跳变。
- `@yeger/vue-masonry-wall` 本身已基于 ResizeObserver 重排，这里只是减少外层列数/列宽的重复计算。
- 验收：拖动窗口时 resize 回调不再逐事件触发重排；列宽实际变化（>10px）后仍正确重排。

---

### P1-1 缩略图优先编码 WebP（JPEG 回退）

**问题现状**
- `src/stores/images.ts:735-738`：`canvas.toBlob(..., "image/jpeg", 0.78)` 固定 JPEG。
- `functions/api/images/index.js:317-320`：只接受 `thumbnail.type === "image/jpeg"`；`:330` 固定存 `thumbs/{id}/{id}.jpg`。
- 好消息：`meta.thumbnailContentType` 与 `/api/thumb/[id]` 的 `content-type` 输出（`thumb/[id].js:34`）已是通用的，旧图继续按 JPEG 输出不受影响。

**参考做法**
- oshiastra 派生图全部为 WebP（含动态 WebP），静态域实测 `Content-Type: image/webp`。

**具体改动**
1. 前端：`canvas.toBlob(cb, "image/webp", 0.8)`；当浏览器不支持 WebP 编码返回 `null`（或 blob 类型非 webp）时回退 `"image/jpeg"`，0.78 质量。
2. 后端 `validateUploadEntry`：放宽为 `image/jpeg` 或 `image/webp`；`persistUpload` 按类型生成扩展名 `thumbs/{id}/{id}.webp` 或 `.jpg`；`hasValidImageSignature` 已兼容 WebP 无需改。
3. 同步上传相关测试与 `scripts/self-check.js` 中的断言。

**注意点与验收**
- `thumbnailContentType` 缺失的历史数据回退 `meta.contentType`（原图白名单内均为浏览器可显示格式，安全）。
- 验收：新上传的 JPEG/PNG 图缩略图请求返回 `image/webp`，不支持编码的客户端仍生成 JPEG；旧图请求正常。

---

### P1-2 灯箱补元信息栏（名称 / 尺寸 / 体积 / 标签）

**问题现状**
- `src/composables/usePhotoSwipe.ts:49-65` 的 `itemData` 没有 `caption`；灯箱内只有图片和工具栏，信息只能在卡片 hover 或 `ImageDetail.vue` 中看到。
- `GalleryGrid.vue` 已把 `data-image-name`、`data-raw-url`、`data-image-id` 挂在 `<a>` 上；`src/utils/format.ts` 已有 `formatSize`；`ImageDetail.vue:51` 已有尺寸+体积展示可复用。

**参考做法**
- oshiastra 灯箱侧栏展示标题、`width × height · MB/KB`、下载按钮、上传者与日期。

**具体改动（二选一）**
1. 在 `linkToItemData` 中增加 `caption`：如 `名称 · W×H · formatSize(size)`；标签可加 `data-image-tags`（JSON 或分隔符）后一并展示。
2. 注册 PhotoSwipe 自定义 UI 元素（`addFilter("uiRegister", ...)`），在右上角或底部显示同样内容，便于移动端布局。

**注意点与验收**
- **防 XSS**：文件名、标签可能来自用户输入或 AI，不得把未转义字符串拼进 HTML。PhotoSwipe 的 `caption` 支持 `{ html: ... }`，若使用 `html` 必须对文本做转义（`textContent` 构造或 HTML 转义函数）；更简单的做法是只用纯文本 `{ text: "..." }`。
- PhotoSwipe 默认 caption 位于底部，需在 `src/assets/main.css` 适配移动端字号与对比度，避免遮挡工具栏。
- 验收：打开灯箱可见名称、尺寸、体积与标签（如有）；含 `<script>` 或特殊字符的名称/标签以纯文本显示；移动端不遮挡按钮。

---

### P1-3 卡片/灯箱 `draggable="false"` + 灯箱邻张预取

**问题现状**
- `src/components/ImageMedia.vue:95-107`：`<img>` 未设 `draggable`，卡片外层是 `<a>`，拖拽会触发原生拖影/链接拖动。
- `src/composables/usePhotoSwipe.ts:196`：`preload: [0, 0]` 只加载当前张，翻页无邻张预取。

**参考做法**
- oshiastra 卡片与灯箱的 `<img>` 均设 `draggable={false}`；邻张预取是本次调研顺带发现的小优化，并非参考站做法。

**具体改动**
1. `ImageMedia.vue` 的 `<img>` 增加 `draggable="false"`。
2. `usePhotoSwipe.ts:196` 的 `preload` 改为 `[1, 0]`（仅预取下一张，控制流量）。

**注意点与验收**
- 若 P0-2 已落地，预取的是 `large` 大图档，流量可接受；若只想预取前一张可改为 `[0, 1]`。
- `scripts/self-check.js:102` 断言了 `preload: [0, 0]`，需同步修改断言与说明。
- 验收：图片不可拖拽；翻到下一张时图片已预载。

---

### P1-4 灯箱轻量过渡/渐进显示（核对项：无需改造）

**现状核对**
- PhotoSwipe 自带 `msrc`（先用列表缩略图显示，再展开为大图）与缩略图 → 大图的展开/收起动画；`usePhotoSwipe.ts:61` 已把列表缩略图作为 `msrc`；`wheelToZoom: true` 已提供滚轮/双击/触屏缩放，能力比参考站灯箱（仅有 Dialog + 单 `<img>`，无缩放/拖拽/手势）更强。

**结论**
- **不需要新增实现**。P0-2 落地后只需确保 `src` 指向 `large` 时 `msrc` 仍是列表缩略图（现状即是），避免重复下载或闪白。

---

## 4. 不建议引入的项（避免过度设计 / YAGNI）

| 项 | 不引入的理由 |
| --- | --- |
| 整栈迁移 Next.js / React / RSC | 参考站首屏约 775 KB（压缩后），lucia-image 首访约 126 KB gzip；迁移无功能收益，成本极高（重写全部组件、路由、管理端） |
| masonic 类虚拟瀑布流 | PhotoSwipe 依赖 DOM 中真实的 `<a data-pswp-width>` 锚点顺序、受保护图 blob 替换与 `orderedLinks()` 可视坐标排序；虚拟化会让未挂载卡片离开 DOM，与 `openById`、受保护缩略图、append/重试状态机冲突。当前每页 24 条游标分页，DOM 开销有限；到万张量级再评估 |
| GSAP 路由转场 / 页面进出场 | 现有 `gsap` 仅在落地页动态 `import()`，reduced-motion 下不加载；把 GSAP 引入画廊导航会让 27.4 KB gzip 的 `gsap` chunk 进入匿名画廊路径。SPA 切换无整页重载，收益低；需要过渡用纯 CSS 即可 |
| Base UI / reka-ui 新灯箱替换 PhotoSwipe | 参考站灯箱实测无缩放/拖拽/滚轮/捏合手势；lucia-image 的 PhotoSwipe 已有缩放、缩略图→大图展开动画、键盘/焦点与工具栏，照搬是功能倒退 |
| 全量列表与元数据内嵌 HTML（RSC 模式） | 参考站 223 条数据已让 HTML 解压 489 KB、gzip 33 KB，且动态渲染不可边缘缓存；`/api/images` 游标分页 + `_index.json` 单次 R2 读取已有清晰缓存策略，不应改成一次性内嵌 |
| 社区功能：点赞、评论、投稿审核、画师榜、Top Contributors | 与"个人免费图床 / 私有 + 可控分享"定位不符，需要账号体系、反滥用、审核与限流后台；现有单管理员模型保持简单 |
| 多语言 URL 路由 + `hreflang` + `noindex` 策略 | 个人中文站点、无多语内容，收益为零；若要优化 `/i/:id` 分享页，更值得做的是按图动态注入 OG meta（参考站也只用了站点统一 OG 图） |
| 独立 `media.` / `static.` 双域 + 7 天缓存策略 | 现有 `/api/thumb`、`/api/raw` 已是 `immutable, 31536000` + Cache API + 严格 purge，比参考站 `max-age=604800` 更强、失效链路更可控；拆域名只在大规模外链分发时才有收益 |
| 每个上传预生成多档派生图（grid/large/orig 全量） | 25 MB 上限 + 浏览器端生成，全量多档会放大上传耗时/内存与 R2 存储，存量图迁移成本高；P0-2 的 `cf.image` 按需生成（方案 B 仅 large 一档）即可 |
| BlurHash / LQIP 占位 | 参考站自身也未做；现有 `aspect-ratio` + 占位背景（`ImageMedia.vue:82-89` 的 `--photo-bg`）已够用，收益边际 |
| `history.scrollRestoration="manual"` + 挂载 `scrollTo(0,0)` | 画廊是自滚动容器（`.gallery-body`），且已按路由 `selectedId` 深链打开；照搬会破坏浏览器回退定位 |

---

## 5. 调研局限与前置确认项

- **未做动态验证**：本次为静态分析，未在真实浏览器测量 LCP / CLS / INP，也未实际点击验证；所有性能收益为代码推断。对参考站交互与加载结论来自 HTML、RSC、JS/CSS 源码与 HTTP 探测，其中"推断"项（如 masonic、Base UI、Tailwind v4）为代码特征识别，非通过 `package.json` 直接读取。
- **参考站无法匿名访问的接口**：`/api/likes/`、`/api/photo-credits/` 对匿名请求返回 `403`，其响应结构仅从客户端代码推断，未实测。
- **本仓库未运行验证**：调研期间未安装依赖，未执行 `pnpm test` / `pnpm build` / `scripts/smoke-live.mjs`；文中行号以基准提交 `b7c3ad2` 为准。`@yeger/vue-masonry-wall` 默认 slot 提供 `{ item, index }` 的说法来自该版本 README，实现前需在已安装依赖中复核。
- **待确认的前置条件**：
  1. Cloudflare 账户 `cf.image` 的套餐与配额/计费状态（决定 P0-2 采用方案 A 还是方案 B）；
  2. 若采用方案 A，需确认公开图 `large` 响应经 `cf.image` 按 `Accept` 输出 AVIF/WebP 的行为符合预期，且动图（GIF/WebP）回源不被转换；
  3. 受保护图（private / unlisted）在 P0-2 中保持现有 blob / raw 流程，不输出 `large`，需在测试中覆盖。
- **已按落地核查修正（2026-12-25）**：
  - **P0-1**：除 `loading="eager"` 与首图 `fetchpriority="high"` 外，管理员首屏私密图在 `eager` 时跳过 `IntersectionObserver` 直接拉取 `blob:`。
  - **P0-2**：`functions/api/images/[id].js` 对 `largeUrl` 同步注入 `?share=`；`ImageDetail.vue` 改用 `source="large"`；`GalleryGrid.vue` 对大于 1600px 的非 GIF/WebP 公开图同步缩放 `data-pswp-width`/`data-pswp-height`；`/api/large/[id]` 内部 `fetch` 去除 `cacheEverything` 与 `cacheTtl`，由外层 `caches.default` 与 `purgeImageCaches`（`raw`/`thumb`/`large`）统一托管。
  - **P0-4**：`@yeger/vue-masonry-wall@6.1.4` 内部已自带 `ResizeObserver` 防抖；实际改动为补充 `:key-mapper="(image) => image.id"` 与 `updateViewportWidth` 的 `10px` 变化阈值。
  - **P1-1**：上传准备阶段合并为单次图像加载 `prepareImageMedia`，WebP 回退 JPEG 时先铺白底 `#ffffff` 再编码。
  - **P1-2**：PhotoSwipe v5 无内置 `caption` 渲染；改用 `pswp.ui.registerElement` 注册 `image-caption` 元素并通过 `textContent` 写入元信息。
  - **P1-3**：PhotoSwipe `preload` 数组方向为 `[后退, 前进]`，仅预取下一张使用 `preload: [0, 1]`。
