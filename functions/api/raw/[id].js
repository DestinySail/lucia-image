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
  // `imageCacheKey` drops the query, so one image owns exactly one raw entry and only
  // `purgeImageCaches` can invalidate it.
  const cacheKey = isPublic ? imageCacheKey(request, "raw", params.id) : null;
  const cached = cacheKey && typeof caches !== "undefined" ? await caches.default.match(cacheKey) : null;
  if (cached) return cached;

  const image = await env.IMAGE_BUCKET.get(meta.imageKey);
  if (!image) return jsonResponse({ error: "Not found" }, 404);

  const response = new Response(image.body, {
    headers: mediaHeaders(meta, meta.contentType || "application/octet-stream", isPublic),
  });

  if (cacheKey && typeof caches !== "undefined") waitUntil?.(caches.default.put(cacheKey, response.clone()));
  return response;
}
