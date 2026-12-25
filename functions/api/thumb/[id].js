import { canReadImage, imageVisibility } from "../../_shared/access.js";
import { imageCacheKey } from "../../_shared/cache.js";
import { jsonResponse, mediaHeaders } from "../../_shared/http.js";

export async function onRequestGet({ params, env, request, waitUntil }) {
  const metaObject = await env.IMAGE_BUCKET.get(`meta/${params.id}.json`);
  if (!metaObject) return jsonResponse({ error: "Not found" }, 404);

  const meta = await metaObject.json();
  // Authorization runs before any cache lookup: only public media may touch the edge cache.
  if (!(await canReadImage(request, env, meta))) return jsonResponse({ error: "Not found" }, 404);
  const isPublic = imageVisibility(meta) === "public";
  // `imageCacheKey` drops the query, so one image owns exactly one thumb entry (stored thumbnail and
  // Image Resizing fallback share it) and only `purgeImageCaches` can invalidate it.
  const cacheKey = isPublic ? imageCacheKey(request, "thumb", params.id) : null;
  const cached = cacheKey && typeof caches !== "undefined" ? await caches.default.match(cacheKey) : null;
  if (cached) return cached;
  if (!meta.thumbnailKey) return transformedOriginal({ meta, request, waitUntil, cacheKey });

  const image = await env.IMAGE_BUCKET.get(meta.thumbnailKey);
  if (!image) return jsonResponse({ error: "Not found" }, 404);

  const response = new Response(image.body, {
    headers: mediaHeaders(meta, meta.thumbnailContentType || meta.contentType || "application/octet-stream", isPublic),
  });

  if (cacheKey && typeof caches !== "undefined") waitUntil?.(caches.default.put(cacheKey, response.clone()));
  return response;
}

async function transformedOriginal({ meta, request, waitUntil, cacheKey }) {
  const isPublic = cacheKey !== null;
  const rawUrl = new URL(`/api/raw/${meta.id}`, request.url);
  // 回源必须带上分享令牌，否则无缩略图的 unlisted 图在分享页会 404。
  const share = new URL(request.url).searchParams.get("share");
  if (share) rawUrl.searchParams.set("share", share);

  // 只转发 x-admin-token；cf-* 等客户端头不能带进内部子请求。
  const headers = new Headers();
  const adminToken = request.headers.get("x-admin-token");
  if (adminToken) headers.set("x-admin-token", adminToken);

  const transformed = await fetch(rawUrl, {
    headers,
    // 只有公开图才能让原始字节进入边缘缓存：cache key 是无鉴权维度的 /api/raw/:id。
    ...(isPublic
      ? {
          cf: {
            image: {
              fit: "scale-down",
              format: "webp",
              quality: 78,
              width: 720,
            },
            cacheEverything: true,
            cacheTtl: 31536000,
          },
        }
      : {}),
  });

  if (!transformed.ok || !transformed.headers.get("content-type")?.startsWith("image/")) {
    return transformed;
  }

  const response = new Response(transformed.body, {
    headers: mediaHeaders(meta, transformed.headers.get("content-type") || meta.contentType || "image/jpeg", isPublic),
  });

  if (cacheKey && typeof caches !== "undefined") waitUntil?.(caches.default.put(cacheKey, response.clone()));
  return response;
}
