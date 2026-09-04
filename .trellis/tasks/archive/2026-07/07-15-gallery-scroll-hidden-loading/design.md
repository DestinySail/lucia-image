# Technical Design

## Component Map

- `GalleryView.vue`: 组合固定顶栏、图库滚动容器、无限加载和受保护原图打开流程；不直接实现图片卡片展示。
- `GalleryGrid.vue`: 渲染 Masonry 卡片、隐藏按钮与展示状态，通过事件把选择、隐藏和删除操作交给页面。
- `ImageMedia.vue`: 负责单张缩略图的稳定占位、原生/鉴权懒加载和 Blob URL 生命周期。
- `usePhotoSwipe.ts`: 维持公开图集与私密单图两个 PhotoSwipe 数据源，并在私密原图到达后刷新当前 slide。
- `images.ts`: 继续作为图片元数据写入和本地状态更新的唯一入口。

## Layout and Scroll Boundary

图库页面增加专用的满视口布局类。`gallery-pane` 使用纵向 flex：`galaxy-header` 固定占据内容高度，`gallery-body` 成为唯一 `overflow-y: auto` 区域。`.galaxy-header` 与 `.gallery-manager` 仅移除自身背景，不改搜索框、按钮和下拉框背景。

`GalleryView` 用 `galleryBody` 模板引用替换 `window` 作为滚动状态源：

- `IntersectionObserver.root` 指向 `galleryBody`；
- 回到顶部读取和设置 `scrollTop`；
- Masonry 追加后的滚动恢复保存 `galleryBody.scrollTop`；
- 页面不再注册 window scroll 监听。

## Thumbnail Loading

公开媒体继续直接赋给 `<img src>` 并使用 `loading="lazy"`。非公开媒体先渲染带宽高比的 `div` 占位，原生 `IntersectionObserver` 确认占位进入视口后才发起一次带 `x-admin-token` 的缩略图请求并创建 Blob URL。组件卸载或源/令牌变化时中止请求并释放对象 URL。

不增加共享图片队列、Service Worker 或缓存抽象；当前分页最多 24 张，单组件观察器足够。

## Protected Original Loading

点击非公开图片时，`usePhotoSwipe` 立即用卡片中已加载的缩略图 Blob 作为单项数据源打开 PhotoSwipe。随后 `GalleryView` 只请求被点击图片的鉴权原图：

1. 建立可取消的原图请求；
2. 将成功响应转换为临时 Blob URL；
3. 更新同一个 PhotoSwipe item 的 `src` 并调用 `refreshSlideContent(0)`；
4. 关闭、切换或卸载时中止请求并释放 Blob URL。

原图尚未完成时下载按钮只提示仍在加载；私密图片继续不提供公开复制链接。

## Hidden and Visibility Contracts

`hidden` 恢复为独立布尔字段，默认 `false`，只影响列表模糊和眼睛图标。`visibility` 继续独立控制 API 授权与合集约束。

- 列表与单图元数据返回规范化 `hidden`；
- 上传元数据写入 `hidden: false`；
- 图片 PATCH 接受 `hidden`，与 tags、collectionIds、visibility、share 共用现有更新入口；
- 聚合索引写入并返回 `hidden`；若现有索引缺少该字段，首次列表请求重建一次索引以恢复旧 meta 中的隐藏状态；
- 卡片隐藏不改变 PhotoSwipe 数据属性或点击行为。

## Compatibility and Migration

现有 R2 图片元数据无需结构迁移：缺少 `hidden` 视为 `false`。聚合索引的缺字段检测只在旧索引上触发一次重建，符合单用户、约一万张以内的现有上限。

## Validation and Rollback

先运行 `pnpm check`、`pnpm build`、`git diff --check`，再提交、推送并运行现有 `pnpm deploy`。使用真实浏览器检查生产布局、隐藏切换、PhotoSwipe 与 Network 请求时序。出现回归时回滚本次单一提交；无持久化 schema 迁移需要撤销。

## Trade-offs

- 私密缩略图进入视口才下载，首屏请求显著减少，但快速滚动时会短暂看到比例占位。
- 私密原图不预取，节省带宽；PhotoSwipe 先显示缩略图，清晰原图仍受实际网络延迟影响。
- 不创建 ADR：这些改动可直接回滚，且没有新的技术锁定。
