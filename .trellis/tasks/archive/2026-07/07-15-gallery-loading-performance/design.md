# Technical Design

## Component Map

- `GalleryView.vue`: 唯一拥有分页观察器、滚动方向和追加中的状态；把滚动容器传给 `GalleryGrid`，并在布局完成后重新武装观察器。
- `GalleryGrid.vue`: 继续只负责 Masonry 卡片展示；新增类型化 `scrollContainer` prop 和 `layoutComplete` emit，把依赖已有的滚动恢复与 redraw 完成事件暴露给页面。
- `ImageMedia.vue`: 继续负责单张媒体按需读取；通过共享的列表加载工具复用图片项上已有的鉴权缩略图 Blob URL。
- `gallery-loading.ts`: 两个最小公共策略：分页是否允许触发，以及私密缩略图的读取/释放。它不持有全局缓存，图片项仍是唯一所有者。
- `images.ts`: 在列表替换、删除和退出登录边界释放图片项持有的鉴权缩略图 URL。

## Pagination Flow

`GalleryView` 记录最近一次 `gallery-body.scrollTop`，只把向下变化视为可加载方向。IntersectionObserver 回调通过纯策略同时检查相交、方向、`hasMore`、store loading 和本地 layout pending。

首次从欢迎页进入时，post-flush watch 等待 `hasMoreImages`、sentinel ref 和滚动容器 ref 同时就绪后安装观察器，避免子组件 redraw 早于父级 sentinel 挂载。后续追加仍由 redraw 完成事件重武装。

分页开始时先断开观察器并设置 layout pending。API 返回新数组后 Masonry 重排；`GalleryGrid` 转发 Masonry 的 `redraw` 事件，页面收到后清除 pending 并重新观察 sentinel。若请求失败或没有追加任何图片，不等待 redraw，直接恢复观察器。

`MasonryWall.scrollContainer` 直接接收 `galleryBody`。依赖在清空列前保存该容器的 `scrollTop`，重排完成后恢复，因此删除页面层的 RAF 手写修正。

## Authenticated Thumbnail Lifetime

私密缩略图成功读取后，Blob URL 写到对应 `ImageItem.authenticatedThumbnailUrl`。Masonry 重建 `ImageMedia` 时，同一个图片对象直接复用 URL，不再次 fetch。组件清理仍中止未完成的请求，但不撤销已归属图片项的 URL。

列表整体替换、删除图片或退出登录时，store 统一撤销并清空这些 URL。缓存生命周期不超过当前已加载列表，不新增持久存储，也不改变服务端 `private, no-store` 契约。

## Compatibility and Risks

- 初始状态和回顶后都不自动补页；必须观察到用户再次向下滚动才允许加载。
- 当前图库本就保留所有已分页图片 DOM；图片项级 Blob URL 不扩大其数量级，且在列表生命周期边界释放。
- 不修改媒体 URL、鉴权头或 PhotoSwipe 数据源。

## Validation

先用 Node 内置测试验证纯分页策略和鉴权缩略图复用，再执行项目自检、类型检查和构建。最后在 Chromium 中记录分页请求数、相同私密缩略图请求数和追加前后 scrollTop。
