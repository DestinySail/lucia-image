# Technical Design

## Session

复用现有签名管理员令牌，同时在登录响应写入 `HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=28800` cookie。`isAdmin` 同时接受现有 header 和 cookie，保留兼容性。登出 API 清除 cookie。

## Authorization

- 增加最小共享函数读取规范化可见性并判断请求是否可读。
- 缺失或非法 `visibility` 一律按 `private`。
- 未授权访问返回 404。
- `/api/images` 在非管理员请求中先过滤 `public`，再搜索和分页；管理员请求返回全部。
- `/api/images/:id`、`/api/raw/:id`、`/api/thumb/:id` 在读取对象后、读取/写入缓存前完成授权。

## Cache

- 只有 `public` 媒体使用 `caches.default` 和 immutable 响应。
- 管理员读取非公开媒体返回 `private, no-store`，不写共享缓存。
- 可见性切换不需要清理私密缓存，因为非公开分支不读取公共缓存；从 public 切到 private 时按图片 URL 清除既有缓存。

## Frontend

- 根路由加载公共图库，不要求登录；`/admin` 负责登录和管理入口。
- 管理员登录后复用同一 store 加载全部图片。
- 卡片和批量工具显示三态可见性，不再使用 `hidden` 作为隐私概念。
