import { canReadImage, imageVisibility } from "../../_shared/access.js";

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
  if (!(await canReadImage(request, env, meta))) return json({ error: "Not found" }, 404);
  const isPublic = imageVisibility(meta) === "public";
  const cached = isPublic && typeof caches !== "undefined" ? await caches.default.match(request) : null;
  if (cached) return cached;
  if (!meta.thumbnailKey) return transformedOriginal({ meta, request, waitUntil, isPublic });

  const image = await env.IMAGE_BUCKET.get(meta.thumbnailKey);
  if (!image) return json({ error: "Not found" }, 404);

  const response = new Response(image.body, {
    headers: {
      "content-type": meta.thumbnailContentType || meta.contentType || "application/octet-stream",
      "cache-control": isPublic ? "public, max-age=31536000, immutable" : "private, no-store",
      ...(isPublic ? { "cdn-cache-control": "public, max-age=31536000, immutable" } : {}),
      "content-disposition": `inline; filename="${encodeURIComponent(meta.name)}"`,
      "x-content-type-options": "nosniff",
    },
  });

  if (isPublic && typeof caches !== "undefined") waitUntil?.(caches.default.put(request, response.clone()));
  return response;
}

async function transformedOriginal({ meta, request, waitUntil, isPublic }) {
  const rawUrl = new URL(`/api/raw/${meta.id}`, request.url);
  const transformed = await fetch(rawUrl, {
    headers: request.headers,
    cf: {
      image: {
        fit: "scale-down",
        format: "auto",
        quality: 78,
        width: 720,
      },
      cacheEverything: true,
      cacheTtl: 31536000,
    },
  });

  if (!transformed.ok || !transformed.headers.get("content-type")?.startsWith("image/")) {
    return transformed;
  }

  const response = new Response(transformed.body, {
    headers: {
      "content-type": transformed.headers.get("content-type") || meta.contentType || "image/jpeg",
      "cache-control": isPublic ? "public, max-age=31536000, immutable" : "private, no-store",
      ...(isPublic ? { "cdn-cache-control": "public, max-age=31536000, immutable" } : {}),
      "content-disposition": `inline; filename="${encodeURIComponent(meta.name)}"`,
      "x-content-type-options": "nosniff",
    },
  });

  if (isPublic && typeof caches !== "undefined") waitUntil?.(caches.default.put(request, response.clone()));
  return response;
}
