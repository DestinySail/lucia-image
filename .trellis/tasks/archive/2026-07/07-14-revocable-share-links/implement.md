# Execution Plan

1. 在共享授权模块加入随机令牌生成、哈希和固定长度校验。
2. 扩展管理员图片 PATCH 的 rotate/revoke 操作和索引安全映射。
3. 让单图、原图、缩略图接受并验证 `share` query。
4. 在路由驱动单图加载、ImageMedia 和 PhotoSwipe 链接中保留分享令牌。
5. 在现有管理员编辑 UI 加入生成、复制、重新生成和撤销。
6. 更新令牌生命周期自检，运行 `pnpm check`、`pnpm build`。
7. 风险点：任何响应泄漏哈希、任何媒体 URL 丢失 query、分享请求误入公共缓存。
