import { imageVisibility } from "./access.js";
import { thumbnailCacheVersion } from "./cache.js";

export function projectImage(meta) {
  return {
    id: meta.id,
    name: meta.name,
    size: meta.size,
    thumbnailSize: meta.thumbnailSize || null,
    tags: Array.isArray(meta.tags) ? meta.tags : [],
    collectionIds: Array.isArray(meta.collectionIds)
      ? meta.collectionIds.filter((id) => typeof id === "string")
      : [],
    visibility: imageVisibility(meta),
    hidden: meta.hidden === true,
    width: meta.width,
    height: meta.height,
    uploadedAt: meta.uploadedAt,
    contentType: meta.contentType,
    thumbnailUrl: `/api/thumb/${meta.id}?v=${encodeURIComponent(thumbnailCacheVersion(meta))}`,
    rawUrl: `/api/raw/${meta.id}`,
    pageUrl: `/i/${meta.id}`,
  };
}

export function isImageIndex(items) {
  return Array.isArray(items) && items.every((item) =>
    Array.isArray(item?.collectionIds) && item.collectionIds.every((id) => typeof id === "string") &&
    imageVisibility(item) === item.visibility &&
    typeof item.hidden === "boolean");
}
