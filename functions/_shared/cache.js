import { logInfo, requestIdOf } from "./log.js";

/** Version query used by thumbnailUrl (`?v=`). The edge cache key ignores it on purpose — see `imageCacheKey`. */
export function thumbnailCacheVersion(meta) {
  return String(meta?.thumbnailSize || meta?.uploadedAt || meta?.id || "");
}

/**
 * Canonical Cache API key for one image/kind pair: the request path with **every query dropped**.
 *
 * The Cache API matches exact Request URLs, so keying on the incoming `request` made each query
 * string its own entry (`?v=<random>`, `?foo=1`, `?share=…`). Production confirmed the consequence:
 * `/api/raw/<id>?v=<random guid>` returned 200 from a *separate* URL, so an anonymous caller could
 * mint unbounded entries per public image (cache eviction + one R2 read per variant) and
 * `purgeImageCaches` could never delete them.
 *
 * `?v=` stays a browser-cache concern: it lives in the URL the UI points at (see
 * `imageProjection.thumbnailUrl`), never in the edge key.
 *
 * Contract: one image occupies exactly one entry per kind, and the only way to invalidate it is
 * `purgeImageCaches`. Anything that can change the bytes or the ACL (currently visibility changes
 * through PATCH / collection cascades, and DELETE) must therefore purge.
 */
export function imageCacheKey(request, kind, id) {
  const url = new URL(`/api/${kind}/${id}`, request.url);
  // An id can never reach us containing `?`/`#`, but clearing them keeps the "no variants"
  // invariant true no matter how the key is built in the future.
  url.search = "";
  url.hash = "";
  return new Request(url);
}

/**
 * Purge every Cache API entry that can hold bytes of one image.
 *
 * The canonical (query-less) keys come from `imageCacheKey`, so they are the same URLs `raw`/`thumb`/`large`
 * read and write. The current `?v=` thumbnail variant is deleted as well: entries written before the
 * key was normalized are still keyed by the full URL after a deploy, and stale ones must not survive.
 *
 * @param {Request} request
 * @param {string} id
 * @param {{ thumbnailVersion?: string; env?: Record<string, any> }} [options]
 */
export async function purgeImageCaches(request, id, { thumbnailVersion, env } = {}) {
  if (typeof caches === "undefined" || !request?.url || !id) return;

  const urls = new Set(["raw", "thumb", "large"].map((kind) => imageCacheKey(request, kind, id).url));
  if (thumbnailVersion) {
    urls.add(new URL(`/api/thumb/${id}?v=${encodeURIComponent(thumbnailVersion)}`, request.url).href);
  }

  await Promise.all([...urls].map((url) => caches.default.delete(new Request(url))));
  // D2: 撤回过一次缓存就要留一条痕迹（私密化后仍命中边缘缓存是隐私事故，必须可回查）。
  logInfo("purge", {
    requestId: requestIdOf(request),
    imageId: id,
    urlCount: urls.size,
    versionedThumb: Boolean(thumbnailVersion),
  }, env);
}
