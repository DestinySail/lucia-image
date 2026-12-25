/**
 * @typedef {"private" | "public" | "unlisted"} ImageVisibility
 * @typedef {{
 *   id: string;
 *   name: string;
 *   size: number;
 *   thumbnailSize: number | null;
 *   tags: string[];
 *   collectionIds: string[];
 *   visibility: ImageVisibility;
 *   hidden: boolean;
 *   width: number | null;
 *   height: number | null;
 *   uploadedAt: string;
 *   contentType: string;
 *   thumbnailUrl: string;
 *   largeUrl: string;
 *   rawUrl: string;
 *   pageUrl: string;
 * }} ProjectedImage
 */

import { imageVisibility } from "./access.js";
import { thumbnailCacheVersion } from "./cache.js";

/**
 * @param {Record<string, any>} meta
 * @returns {ProjectedImage}
 */
export function projectImage(meta) {
  return {
    id: meta.id,
    // ponytail: name/uploadedAt 必须始终是字符串：isImageIndex 依赖这两个字段的类型判断索引是否有效，
    // 历史 meta 缺字段时若投影出 undefined，重建出的索引会永远"无效"→ 每次 list 都全量重建。
    name: String(meta.name ?? ""),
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
    uploadedAt: String(meta.uploadedAt ?? ""),
    contentType: meta.contentType,
    thumbnailUrl: `/api/thumb/${meta.id}?v=${encodeURIComponent(thumbnailCacheVersion(meta))}`,
    largeUrl: `/api/large/${meta.id}`,
    rawUrl: `/api/raw/${meta.id}`,
    pageUrl: `/i/${meta.id}`,
  };
}

export function isImageIndex(items) {
  return Array.isArray(items) && items.every((item) =>
    typeof item?.name === "string" &&
    typeof item.uploadedAt === "string" &&
    Array.isArray(item?.collectionIds) && item.collectionIds.every((id) => typeof id === "string") &&
    imageVisibility(item) === item.visibility &&
    typeof item.hidden === "boolean");
}
