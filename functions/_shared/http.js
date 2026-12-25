/**
 * @param {unknown} data
 * @param {number} [status]
 * @param {Record<string, string>} [extraHeaders]
 */
export function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...extraHeaders,
    },
  });
}

/** @param {string} value */
export function encodeRfc5987(value) {
  return encodeURIComponent(value).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** @param {unknown} name */
export function contentDispositionInline(name) {
  const cleanName = String(name ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim() || "image";
  const ascii = cleanName.replace(/[^\x20-\x7e]/g, "_").replace(/[\\"]/g, "_");
  const asciiFallback = !ascii || /^_+$/.test(ascii) ? "image" : ascii;
  return `inline; filename="${asciiFallback}"; filename*=UTF-8''${encodeRfc5987(cleanName)}`;
}

/**
 * @param {{ name?: unknown } | null | undefined} meta
 * @param {string} contentType
 * @param {boolean} isPublic
 * @returns {Record<string, string>}
 */
export function mediaHeaders(meta, contentType, isPublic) {
  return {
    "content-type": contentType,
    // Browser-side caching only: deliberately omits cdn-cache-control so purgeImageCaches covers the single edge cache.
    "cache-control": isPublic ? "public, max-age=31536000, immutable" : "private, no-store",
    "content-disposition": contentDispositionInline(meta?.name),
    "x-content-type-options": "nosniff",
  };
}
