import type { ProjectedImage } from "../functions/_shared/image-projection.js";

export type ImageVisibility = "private" | "public" | "unlisted";

export interface ImageItem {
  id: string;
  name: string;
  size: number;
  width: number | null;
  height: number | null;
  uploadedAt?: string;
  contentType?: string;
  rawUrl: string;
  largeUrl?: string;
  thumbnailUrl?: string;
  thumbnailSize?: number | null;
  /** Browser-only Blob URL for an authenticated thumbnail. */
  authenticatedThumbnailUrl?: string;
  tags?: string[];
  collectionIds?: string[];
  visibility?: ImageVisibility;
  hidden?: boolean;
  pageUrl: string;
}

export interface ImageCollection {
  id: string;
  name: string;
  visibility: "private" | "public";
  createdAt: string;
}

type AssertAssignable<T, U extends T> = U;
type AssertExactKeys<T extends U, U> = [Exclude<keyof T, keyof U>] extends [never] ? true : never;
// 编译期锁定前后端投影字段：后端 projectImage 返回类型若出现失步，vue-tsc 立即报错。
type _ProjectedMatchesImageItem = AssertAssignable<ImageItem, ProjectedImage>;
type _ProjectedKeysCovered = AssertExactKeys<ProjectedImage, ImageItem>;
type _ImageItemKeysCovered = [Exclude<Exclude<keyof ImageItem, "authenticatedThumbnailUrl">, keyof ProjectedImage>] extends [never] ? true : never;
void (0 as unknown as _ProjectedMatchesImageItem | _ProjectedKeysCovered | _ImageItemKeysCovered);
