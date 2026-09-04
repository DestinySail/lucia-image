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
  thumbnailUrl?: string;
  thumbnailSize?: number | null;
  /** Browser-only Blob URL for an authenticated thumbnail. */
  authenticatedThumbnailUrl?: string;
  tags?: string[];
  collectionIds?: string[];
  visibility?: ImageVisibility;
  hidden?: boolean;
  pageUrl: string;
  color?: string;
  ratio?: string;
  demo?: boolean;
}

export interface ImageCollection {
  id: string;
  name: string;
  visibility: "private" | "public";
  createdAt: string;
}
