interface CacheStorage {
  readonly default: Cache;
}

interface CloudflareImageOptions {
  fit?: "scale-down" | "contain" | "cover" | "crop" | "pad";
  format?: "auto" | "avif" | "webp" | "json" | "jpeg";
  quality?: number;
  width?: number;
  height?: number;
}

interface RequestInit {
  cf?: {
    image?: CloudflareImageOptions;
    cacheEverything?: boolean;
    cacheTtl?: number;
  };
}
