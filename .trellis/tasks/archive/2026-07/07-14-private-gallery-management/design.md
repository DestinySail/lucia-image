# Technical Design

## Architecture

保留 Vue 3 + Pinia 前端、Pages Functions API、R2 文件/元数据/索引。功能按三个子任务串行交付，共享向后兼容的图片元数据：

```text
meta/{id}.json
  tags: string[]
  collectionIds: string[]
  visibility: "private" | "public" | "unlisted"
  shareTokenHash?: string

meta/_index.json          # 可列表字段的聚合索引
collections/_index.json   # 扁平合集定义
```

缺少 `visibility` 的历史图片在读取时视为 `private`。合集使用 UUID，图片可属于多个合集。分享令牌由 Web Crypto 生成，R2 只保存 SHA-256 哈希。

## Boundaries

- 图片元数据变更由现有 `/api/images` 与 `/api/images/:id` 路由负责。
- 合集定义由一个管理员专用 `/api/collections` 路由负责，不建立通用仓储层。
- 可见性判断位于服务端读取入口；前端仅展示结果，不承担安全边界。
- 管理员媒体访问改用 HttpOnly、Secure、SameSite cookie，使 `<img>` 和 PhotoSwipe 无需在 URL 暴露管理令牌。
- 公开资源可使用边缘缓存；私密、管理员和分享令牌请求在鉴权后返回且不得进入公共缓存。

## Compatibility and Migration

- 旧 `tags` 缺失时继续视为空数组。
- 旧 `collectionIds` 缺失时视为空数组。
- 所有旧图片默认 `private`；不做会意外公开数据的批量迁移。
- 现有 `hidden` 在可见性阶段被 UI 和 API 的 `visibility` 替代；旧字段可暂时保留在 R2，不再作为授权依据。

## Trade-offs

- R2 聚合索引采用单管理员 last-write-wins；10,000 张以内足够，出现多写并发再迁移 D1/DO。
- 批量编辑先顺序复用单图 PATCH，避免新增批量事务协议；真实批量延迟不可接受时再增加批量端点。
- 合集索引是单个小 JSON；规模上限与当前个人图库一致。

## Rollback

每个子任务单独验证和提交。新增字段均向后兼容；回滚前端/API 后，旧代码会忽略这些字段。可见性阶段不能在生产部署中只回滚部分读取入口。
