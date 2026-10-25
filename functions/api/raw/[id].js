import { canReadImage, imageVisibility } from "../../_shared/access.js";
import { imageCacheKey } from "../../_shared/cache.js";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });

export async function onRequestGet({ params, env, request, waitUntil }) {
  const metaObject = await env.IMAGE_BUCKET.get(`meta/${params.id}.json`);
  if (!metaObject) return json({ error: "Not found" }, 404);

  const meta = await metaObject.json();
  // Authorization runs before any cache lookup: only public media may touch the edge cache.
  if (!(await canReadImage(request, env, meta))) return json({ error: "Not found" }, 404);
  const isPublic = imageVisibility(meta) === "public";
  // `imageCacheKey` drops the query, so one image owns exactly one raw entry and only
  // `purgeImageCaches` can invalidate it.
  const cacheKey = isPublic ? imageCacheKey(request, "raw", params.id) : null;
  const cached = cacheKey && typeof caches !== "undefined" ? await caches.default.match(cacheKey) : null;
  if (cached) return cached;

  const image = await env.IMAGE_BUCKET.get(meta.imageKey);
  if (!image) return json({ error: "Not found" }, 404);

  const response = new Response(image.body, {
    headers: {
      "content-type": meta.contentType || "application/octet-stream",
      // Browser-side caching only. There is deliberately no `cdn-cache-control`: live responses are
      // `cf-cache-status: DYNAMIC`, so the CDN layer never cached media and the header only implied a
      // second cache that `purgeImageCaches` cannot reach. The single edge cache is the Cache API
      // entry above, invalidated only by `purgeImageCaches`.
      "cache-control": isPublic ? "public, max-age=31536000, immutable" : "private, no-store",
      "content-disposition": `inline; filename="${encodeURIComponent(meta.name)}"`,
      "x-content-type-options": "nosniff",
    },
  });

  if (cacheKey && typeof caches !== "undefined") waitUntil?.(caches.default.put(cacheKey, response.clone()));
  return response;
}
