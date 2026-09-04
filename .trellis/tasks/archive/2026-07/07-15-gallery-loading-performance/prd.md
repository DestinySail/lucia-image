# 优化图片列表加载体验

## Goal

让图片列表只在用户向下接近末尾时追加一页，追加过程中不重复请求、不跳动；Masonry 重排不得重复下载已经加载的私密缩略图。

## Background

- `src/views/GalleryView.vue:233` 的加载观察器只判断 sentinel 是否相交，没有判断滚动方向或当前追加是否仍在进行；Masonry 重排时 sentinel 会短暂进入观察区，形成连续分页请求，平滑回顶也可能误触发。
- `src/views/GalleryView.vue:249` 用手写 scrollTop 快照和单帧 RAF 修复位置，但 `@yeger/vue-masonry-wall` 已提供 `scroll-container`，手写恢复与组件异步重排存在竞态。
- `src/components/ImageMedia.vue:41` 把私密缩略图 Blob URL 绑定到单个组件生命周期；Masonry 每次追加都会回收并重建旧卡片，因此旧缩略图会被撤销并再次请求，请求量随分页增长。
- 现有列表使用 24 张一页、独立滚动容器、PhotoSwipe 和带管理员令牌的私密媒体读取；这些契约必须保留。

## Requirements

- R1: 只有 sentinel 相交、仍有下一页、当前没有加载并且用户正在向下滚动时，才允许发起分页请求。
- R2: 一次分页请求及其 Masonry 重排完成前，不得并发或串联触发第二次分页请求；失败后仍允许用户再次向下重试。
- R3: 点击“回到顶部”和向上滚动不得触发分页请求。
- R4: 将图库滚动容器交给现有 Masonry 依赖负责位置恢复，删除竞态性的手写 RAF 滚动修正；追加后视口不得可感知跳动。
- R5: 已加载的私密缩略图在同一列表数据生命周期内由图片项复用，Masonry 回收卡片不得重复请求；列表替换、图片删除或退出登录时必须撤销相应 Blob URL。
- R6: 不新增依赖；继续使用现有 24 张分页、IntersectionObserver、Masonry、PhotoSwipe、隐藏状态、合集与可见性权限。
- R7: 使用 Node 内置测试运行器留下最小回归测试，覆盖回顶不加载、加载中不重复以及私密缩略图复用/释放。

## Acceptance Criteria

- [x] 向下接近末尾时每次只出现一个 `/api/images?...cursor=...` 请求，响应和布局完成前不会重复追加。
- [x] 点击“回到顶部”后图片列表平滑回到顶部，Network 中不新增分页请求。
- [x] 追加一页前后的 `gallery-body.scrollTop` 保持稳定，无可见闪回顶部或二次跳动。
- [x] Masonry 重排后已加载私密缩略图不再次请求；刷新/搜索/合集切换、删除或退出登录会释放不再使用的 Blob URL。
- [x] `pnpm test` 先红后绿，`pnpm check`、`pnpm build` 和 `git diff --check` 通过。
- [x] 在真实 Chromium 中验证下拉、追加、回顶和请求数量。

## Out of Scope

- 虚拟列表、Service Worker、持久缓存、Masonry 替换或新依赖。
- 改动分页大小、图片 API、PhotoSwipe、权限、合集、隐藏或视觉设计。
