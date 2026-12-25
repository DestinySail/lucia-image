import { canReadImage, imageVisibility } from "../../_shared/access.js";
import { imageCacheKey } from "../../_shared/cache.js";
import { jsonResponse, mediaHeaders } from "../../_shared/http.js";

const TRANSFORMABLE_TYPES = new Set(["image/jpeg", "image/png", "image/avif"]);
const LARGE_WIDTH = 1600;

function shouldTransform(meta, isPublic) {
  if (!isPublic || !TRANSFORMABLE_TYPES.has(meta.contentType)) return false;
  const width = Number(meta.width);
  return !(width > 0 && width <= LARGE_WIDTH);
}

export async function onRequestGet({ params, env, request, waitUntil }) {
  const metaObject = await env.IMAGE_BUCKET.get(`meta/${params.id}.json`);
  if (!metaObject) return jsonResponse({ error: "Not found" }, 404);

  const meta = await metaObject.json();
  // Authorization runs before any cache lookup: only public media may touch the edge cache.
  if (!(await canReadImage(request, env, meta))) return jsonResponse({ error: "Not found" }, 404);

  const isPublic = imageVisibility(meta) === "public";
  const cacheKey = isPublic ? imageCacheKey(request, "large", params.id) : null;
  const cached = cacheKey && typeof caches !== "undefined" ? await caches.default.match(cacheKey) : null;
  if (cached) return cached;

  if (shouldTransform(meta, isPublic)) {
    let transformed = null;
    try {
      transformed = await fetch(new URL(`/api/raw/${meta.id}`, request.url), {
        cf: {
          image: {
            fit: "scale-down",
            format: "webp",
            quality: 82,
            width: LARGE_WIDTH,
          },
        },
      });
    } catch {
      transformed = null;
    }

    if (transformed?.ok && transformed.headers.get("content-type")?.startsWith("image/")) {
      const response = new Response(transformed.body, {
        headers: mediaHeaders(meta, transformed.headers.get("content-type") || meta.contentType, true),
      });
      if (cacheKey && typeof caches !== "undefined") waitUntil?.(caches.default.put(cacheKey, response.clone()));
      return response;
    }
    transformed?.body?.cancel?.().catch(() => null);
  }

  const image = await env.IMAGE_BUCKET.get(meta.imageKey);
  if (!image) return jsonResponse({ error: "Not found" }, 404);

  const response = new Response(image.body, {
    headers: mediaHeaders(meta, meta.contentType || "application/octet-stream", isPublic),
  });
  if (cacheKey && typeof caches !== "undefined") waitUntil?.(caches.default.put(cacheKey, response.clone()));
  return response;
}
