# Implementation Plan

1. 建立 TDD 红灯
   - 新增一个 Node 内置测试文件，断言回顶/加载中不允许分页、正常向下允许分页。
   - 断言同一图片的鉴权缩略图只 fetch 一次，释放边界会 revoke 并清空 URL。
   - 增加 `pnpm test` 并运行，确认因生产模块尚不存在而失败。

2. 修复分页触发和滚动恢复
   - 实现最小分页策略函数。
   - `GalleryView` 记录方向、加载布局门闩，加载前断开 observer。
   - `GalleryGrid` 透传 `scrollContainer` 并上报 Masonry redraw 完成。
   - 删除手写 scrollTop + RAF 恢复。

3. 消除 Masonry 重排造成的私密缩略图重复请求
   - 在图片项上复用已授权缩略图 Blob URL。
   - 在列表替换、删除和退出登录时统一释放。
   - 保持未完成请求在组件清理时可取消。

4. 回归和真实浏览器验证
   - 更新现有 `scripts/self-check.js` 的滚动契约断言。
   - 运行 `pnpm test`、`pnpm check`、`pnpm build`、`git diff --check`。
   - Chromium 验证下拉只请求一页、回顶零请求、追加不跳、旧私密缩略图不重取。

## Risk and Rollback Points

- 风险集中在 `GalleryView.vue` observer 重武装时序与 Blob URL 生命周期。
- 任何失败路径都必须解除 layout pending，避免无限滚动永久失效。
- 变更不触及 API 或持久化数据；回滚前端提交即可恢复。
