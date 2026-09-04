# Design

## Data flow

```text
meta/{id}.json → shared image projection → meta/_index.json → list API → Pinia → cards / PhotoSwipe
```

- 共享投影同时供线上 rebuild、上传 upsert、单图响应和 `scripts/rebuild-r2-index.mjs` 使用；索引项缺 `collectionIds`、合法 `visibility` 或布尔 `hidden` 时重建。
- `GalleryManager` 只生成“缺少目标合集”的差量，继续调用 `updateImagesSequential()`；服务端仍是可见性与合集约束的信任边界。
- `GalleryGrid` 从 props 派生合集名称徽标，不拥有网络或编辑状态。
- `usePhotoSwipe` 构建完整视觉顺序，受保护 item 的 `src` 只用缩略图/占位；`GalleryView` 在当前图片变化时负责单个鉴权原图请求、abort、decode 和 Blob 释放。

## Component map

| Component | Responsibility | Contract |
|---|---|---|
| `GalleryView` | 页面、分页及当前受保护原图生命周期 | images/collections props down; card events and viewer change up |
| `GalleryManager` | 合集目标选择和差量提交 | `selectedIds` / `managing` models; `collectionChanged` event |
| `GalleryGrid` | 卡片、归属徽标、选择事件 | typed props; no store mutation |
| `usePhotoSwipe` | 完整 viewer 顺序及工具栏 | `onChange(id, protected)` callback; replace current source by id |

## Validation

- Node tests cover shared index schema and collection add delta.
- Existing self-check reverses the obsolete “private slides are excluded” contract.
- Browser smoke uses one mixed sequence and throttled network to verify request timing and progressive rendering.
