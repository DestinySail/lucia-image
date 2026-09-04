/** Version query used by thumbnailUrl (`?v=`). */
export function thumbnailCacheVersion(meta) {
  return String(meta?.thumbnailSize || meta?.uploadedAt || meta?.id || "");
}

/**
 * Purge Cache API entries for raw/thumb of an image.
 * Cache API matches exact Request URLs; we delete no-query forms and the current ?v= version.
 */
export async function purgeImageCaches(request, id, { thumbnailVersion } = {}) {
  if (typeof caches === "undefined" || !request?.url || !id) return;

  const urls = [
    new URL(`/api/raw/${id}`, request.url),
    new URL(`/api/thumb/${id}`, request.url),
  ];
  if (thumbnailVersion) {
    urls.push(new URL(`/api/thumb/${id}?v=${encodeURIComponent(thumbnailVersion)}`, request.url));
  }

  await Promise.all(urls.map((url) => caches.default.delete(new Request(url))));
}
