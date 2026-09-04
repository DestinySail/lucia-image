# Implementation Plan

1. 恢复隐藏元数据契约
   - 在图片类型、列表/单图 API、上传默认值和 PATCH 返回中加入独立 `hidden`。
   - 让旧聚合索引缺少 `hidden` 时重建一次，保留旧 meta 状态。
   - 复用 `updateImageMetadata` 更新单图隐藏状态，不增加新请求层。

2. 恢复卡片隐藏交互
   - 在 `GalleryGrid` 恢复眼睛按钮、模糊 class 和无障碍标签。
   - 在 `GalleryView` 处理隐藏事件、成功后更新当前卡片并提示。
   - 恢复最小 CSS，确保 hover 不解除 blur，且不影响 PhotoSwipe 点击。

3. 建立独立图片滚动容器
   - 给图库主页面增加专用满视口类，`gallery-body` 成为唯一滚动容器。
   - 移除两处指定背景。
   - 将无限加载 observer、回到顶部和 Masonry 滚动恢复改到 `galleryBody`。
   - 验证桌面与移动断点不会让顶栏后方出现图片。

4. 按需加载私密缩略图
   - `ImageMedia` 对公开图片保留原生 lazy loading。
   - 对私密图片观察稳定比例占位，进入视口后才执行鉴权 fetch。
   - 中止失效请求并释放 Blob URL；失败时保持占位。

5. 让私密 PhotoSwipe 先开后换原图
   - `usePhotoSwipe` 增加私密占位打开与当前 slide 源替换能力。
   - `GalleryView` 在打开后异步请求单张原图，处理关闭/重复点击/失败和清理。
   - 保持公开图集过滤、复制、下载和私密链接限制不变。

6. 留下一个可运行回归检查
   - 更新 `scripts/self-check.js`，覆盖独立 hidden 契约、容器滚动、私密缩略图按需加载及 PhotoSwipe 异步替换路径。
   - 运行 `pnpm check`、`pnpm build`、`git diff --check`。

7. 生产交付与 Network 验证
   - 审查 diff 后创建单一提交并推送 `master`。
   - 运行 `pnpm deploy`，确认生产根页面与 API。
   - 在真实浏览器登录后清空 Network，分别验证首屏、滚动、私密/公开原图、隐藏切换和无失败请求。

## Risk and Rollback Points

- 风险文件：`GalleryView.vue` 的滚动根切换、`usePhotoSwipe.ts` 的运行时 slide 刷新、`functions/api/images/index.js` 的一次性索引重建。
- 每一步优先复用现有状态和 API；不新增依赖或额外组件。
- 生产异常时回滚本次提交并重新部署上一版本。
