# Execution Plan

1. 完成 `07-14-collection-organization`：标签编辑、合集 CRUD/筛选、图片多选与顺序批量更新。
2. 完成 `07-14-image-visibility`：cookie 管理会话、三态可见性、所有读取入口的统一授权与缓存隔离。
3. 完成 `07-14-revocable-share-links`：令牌生成/哈希/校验、分享页参数传递、撤销与重新生成。
4. 每个子任务分别运行 `pnpm check` 和 `pnpm build`，通过后再进入下一个子任务。
5. 最终检查三类访问者：匿名、管理员、持分享令牌者；覆盖列表、单图元数据、原图和缩略图。
6. 部署不在本任务默认范围内；本地验证通过后由用户决定是否执行现有 `pnpm deploy`。
