# Execution Plan

1. 扩展 `ImageItem`、公开元数据映射和索引重建字段。
2. 扩展单图 PATCH 的标签/合集校验、元数据写入和聚合索引同步。
3. 新增最小合集 API 与 R2 `collections/_index.json` 存储。
4. 在 Pinia store 增加合集加载、图片元数据更新和顺序批量动作。
5. 在现有图库加入合集筛选、管理模式、多选和编辑对话框。
6. 更新 `scripts/self-check.js`，运行 `pnpm check`、`pnpm build`。
7. 风险点：合集删除的跨对象清理、连续 PATCH 的索引一致性；失败时先回滚本子任务文件。
