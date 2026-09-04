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

  const image = await env.IMAGE_BUCKET.get(meta.imageKey);
  if (!image) return json({ error: "Not found" }, 404);

  const response = new Response(image.body, {
    headers: {
      "content-type": meta.contentType || "application/octet-stream",
      "cache-control": isPublic ? "public, max-age=31536000, immutable" : "private, no-store",
      ...(isPublic ? { "cdn-cache-control": "public, max-age=31536000, immutable" } : {}),
      "content-disposition": `inline; filename="${encodeURIComponent(meta.name)}"`,
      "x-content-type-options": "nosniff",
    },
  });

  if (isPublic && typeof caches !== "undefined") waitUntil?.(caches.default.put(request, response.clone()));
  return response;
}
