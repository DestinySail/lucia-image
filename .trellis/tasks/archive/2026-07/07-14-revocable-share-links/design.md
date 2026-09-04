# Technical Design

## Token Lifecycle

- 使用 `crypto.getRandomValues` 生成 32 字节随机令牌并编码为 URL-safe hex。
- 使用 `crypto.subtle.digest("SHA-256", ...)` 保存和比较哈希。
- 扩展管理员单图 PATCH：`share: "rotate"` 生成新令牌并设置 `visibility: "unlisted"`；`share: "revoke"` 删除哈希并设置 `visibility: "private"`。
- 明文令牌仅在 rotate 响应返回一次。

## Request Flow

分享 URL 为 `/i/{id}?share={token}`。前端读取 query，将它附加到 `/api/images/{id}`；服务端返回的 `rawUrl`、`thumbnailUrl` 和 `pageUrl` 继续携带同一令牌。原图和缩略图使用相同哈希校验。

## Security and Cache

- 令牌是 bearer secret；不记录到应用日志，不写本地存储。
- 使用固定长度字节比较哈希。
- 分享响应 `private, no-store` 且不读写 `caches.default`。
- API 的公开元数据映射永不包含哈希。

## UI

在管理员现有图片管理对话框中加入“生成/重新生成链接”“复制”“撤销”；不创建分享管理中心。
