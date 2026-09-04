# Technical Design

## Data

- 图片元数据和聚合索引新增 `collectionIds: string[]`。
- 合集保存到 `collections/_index.json`，元素为 `{ id, name, createdAt }`。
- 标签限制为最多 20 个、每项最多 30 个 Unicode 字符；合集名称最多 60 个字符。

## API

- 扩展 `PATCH /api/images/:id`，接受 `tags`、`collectionIds` 中至少一个字段，并继续兼容当前字段直到可见性子任务替换它。
- 新增单文件 `/api/collections`：GET 列表，POST 创建，PATCH 重命名，DELETE 删除。
- 删除合集后顺序清理相关图片元数据与聚合索引；单用户场景接受 O(n) 扫描。

## UI

- 复用现有图库、Pinia store、Dialog/Button/Input 组件和卡片覆盖层。
- 管理员图库增加管理模式、多选框、合集筛选和一个复用的编辑对话框；不另建管理路由。
- 批量操作逐张 await 现有 PATCH，最后只显示一次结果提示。

## Failure Handling

- API 先校验完整请求再写 R2。
- 图片元数据写成功但索引写失败时使模块缓存失效，沿用现有重建机制。
- 批量操作保留失败项的选择状态，便于重试。
