# Image Access Contract

## Scenario: Tab-scoped administration and mixed visibility

### 1. Scope / Trigger

Use this contract when changing authentication, image visibility, public listing, private media rendering, or edge caching. Authorization is enforced by Cloudflare Workers handlers; UI hiding is never sufficient.

### 2. Signatures

- `POST /api/auth` with `x-admin-password` returns `{ ok: true, token: string }`. A wrong password returns `401`; a request over the per-IP login limit returns `429` with `Retry-After: 60` (the two conditions must be distinguishable by status code alone).
- `GET /api/auth` with `x-admin-token` returns `{ authenticated: boolean }`.
- `DELETE /api/auth` returns `{ ok: true }`; it is stateless — the server keeps no session, the client only drops `sessionStorage["lucia_admin_token"]`.
- `GET /api/images?limit=&cursor=&search=&collection=` returns `{ images, cursor, hasMore, total }`. `limit` defaults to `24` and is clamped to `1..100`; a non-numeric `limit` falls back to `24` (never `NaN`); an unknown `cursor` returns `400 { error: "Invalid cursor" }` instead of silently restarting at page 1.
- Admin token format: `` `${expiresAt}.${hex(HMAC_SHA256(ADMIN_PASSWORD, tokenPayload))}` `` where `tokenPayload(expiresAt, env)` is `ADMIN_TOKEN_VERSION.trim() + "." + expiresAt` when `env.ADMIN_TOKEN_VERSION` is a non-empty value (string, or normalized with `String()`), otherwise just `expiresAt` (legacy-compatible).
- Optional secret/env: `ADMIN_TOKEN_VERSION` — changing it invalidates all outstanding admin tokens without changing the password.
- `ADMIN_PASSWORD` stays the login verifier; when `ADMIN_TOKEN_SECRET` is configured, it isolates HMAC token signing from the password so a leaked token cannot be used to brute-force `ADMIN_PASSWORD` offline.
- `ImageItem.visibility: "private" | "public" | "unlisted"`.
- `ImageItem.hidden?: boolean` is a presentation flag independent from visibility.
- `PATCH /api/images/:id` accepts `{ visibility?, hidden?, tags?, collectionIds?, share? }`; `hidden`, when present, must be boolean.
- `POST /api/images` (admin) accepts the legacy single `image` form or a `manifest` batch of 1–3 indexed image/thumbnail fields. Legacy success returns `{ image, tagsWarning }`; batch success/partial success returns `{ images: [{ clientId, image, tagsWarning }], errors: [{ clientId, error }] }` with `201` when any item succeeds.
- `POST /api/tags/backfill` (admin) writes **only** `tags` back to `meta/{id}.json`, after re-reading the current meta and confirming `visibility`, `collectionIds`, and `hidden` still match the snapshot it started from.
- `GET /api/thumb/:id` without `meta.thumbnailKey` renders through Image Resizing by fetching `/api/raw/:id`; that fallback request must preserve the `?share=` query and forward only `x-admin-token` (never the client's full header set).
- `thumbnailCacheVersion(meta)` → `String(meta.thumbnailSize || meta.uploadedAt || meta.id || "")` — same value as `thumbnailUrl` `?v=`.
- `purgeImageCaches(request, id, { thumbnailVersion? })` deletes the canonical Cache API entries for `/api/raw/:id`, `/api/thumb/:id`, and `/api/large/:id` (see `imageCacheKey`), and additionally the legacy `/api/thumb/:id?v=<version>` variant when a version is provided.
- `imageCacheKey(request, kind, id)` → `Request` for `/api/<kind>/<id>` with every query string and hash stripped. Use it for `caches.default.match`, `caches.default.put`, and purge; never key the Cache API on the raw incoming URL.
- `GET /api/large/:id` serves the 1600px lightbox variant (`largeUrl`). Authorization runs before Cache API lookup. Only public `image/jpeg` / `image/png` / `image/avif` images with unknown width or width `> 1600` pass through `cf.image` (`fit: "scale-down"`, `format: "webp"`, `quality: 82`, `width: 1600`, without `cacheEverything` or `cacheTtl`). GIF, WebP, width `<= 1600`, `cf.image` fallback failures, and non-public images read the original object from R2; non-public responses return `private, no-store` and never touch the Cache API.
- Optional secret/env: `ADMIN_TOKEN_SECRET` — when set, HMAC admin tokens are signed with `ADMIN_TOKEN_SECRET` instead of `ADMIN_PASSWORD`, preventing offline brute force against the password from a leaked token. Leaving it unset preserves compatibility by falling back to `ADMIN_PASSWORD`.
- `GET /i/:id` injects HTML-escaped OpenGraph / Twitter Card meta tags (`og:image` pointing to `/api/large/:id`) **only** when `imageVisibility(meta) === "public"`. `private` and `unlisted` images (even with `?share=`) return the default SPA `index.html` verbatim without revealing metadata.
- `usePhotoSwipeGallery(gallery, onClose?, onChange?)`, where `onChange(id, protectedImage)` fires for the active visual-order slide.
- `replaceCurrentSource(id, objectUrl)` updates only the currently active protected slide and returns `false` when the user has already navigated away.

### 3. Contracts

- The password is used for one request only and is never stored.
- The signed token is stored at `sessionStorage["lucia_admin_token"]`; closing the tab removes the browser session, while reloads and same-tab navigation retain it. Never use `localStorage` for the token or password.
- No admin cookie is set or accepted. Protected metadata and media requests send `x-admin-token`.
- Login throttling is per client IP (5 attempts per rolling minute, records under `auth-rate/` in R2). Exhausting the window returns `429` with `Retry-After: 60`; a wrong password that is still within the window returns `401`. Rate-limit state must never be reported as a password failure.
- `GET /api/images` is the only list surface: `limit` (default 24, clamped 1–100, non-numeric → 24), `search`, `collection`, `cursor`. An unknown `cursor` is a `400`, never a silent page-1 restart — a silent restart duplicates cards and pins `hasMore: true` forever.
- `GET /api/thumb/:id` falls back to Image Resizing when the stored thumbnail is missing. The fallback must keep the `share` query so an unlisted image still renders, must forward only `x-admin-token`, and must not attach `cf.cacheEverything` / a long `cacheTtl` unless the image is public — otherwise private bytes can enter an edge cache keyed without identity.
- A private `<img>` cannot attach custom headers, so `ImageMedia` keeps a sized non-`img` placeholder until it intersects the viewport, then fetches the bytes with the token and renders an object URL.
- A completed private thumbnail object URL belongs to `ImageItem.authenticatedThumbnailUrl`, not to one Masonry component instance. `ImageMedia` aborts only an in-flight request on cleanup; the store revokes completed URLs when an item leaves the list, the list is replaced, or the admin logs out.
- Authenticated thumbnail object URLs are globally LRU-capped (`AUTH_THUMB_LIMIT = 40` in `gallery-loading.ts`). Eviction revokes the blob and deletes `authenticatedThumbnailUrl`. When the `<img>` errors after eviction, `ImageMedia` must clear the stale field, re-arm IntersectionObserver, and allow a re-fetch — not leave an empty card forever.
- Authenticated thumbnail fetches are globally capped at six concurrent requests and deduplicated per `ImageItem`. Each component owns an abort subscription; abort the shared request only after every subscriber has left, and never start a queued request whose subscribers already aborted.
- Logged-in PhotoSwipe uses one complete data source in current Masonry visual order, including public, private, unlisted, and collection-owned cards. `data-shareable` controls public link/download actions only; it must never filter previous/next navigation.
- Protected slide item data uses only an already-authorized `blob:` thumbnail (or a safe data placeholder) as `src`/`msrc`; it must never expose the protected raw URL to PhotoSwipe's neighbor loader.
- PhotoSwipe sets `preload: [0, 1]` (preload one next slide in the forward direction). On `change`, only the active protected image is fetched once with `x-admin-token`, decoded as an object URL, and applied to the current image element in place so PhotoSwipe does not rebuild or flash the slide.
- Before switching, the previous protected content resets to its thumbnail. Switching, closing, or unmounting aborts the old original request and revokes its object URL. Protected originals are never prefetched on scroll, hover, or as adjacent slides.
- `hidden` only blurs the gallery card and controls the eye icon. It never changes listing authorization, collection membership, share behavior, or PhotoSwipe access.
- Missing/invalid visibility normalizes to `private`. Anonymous lists contain only `public` images.
- Authorization runs before Cache API lookup. Only public media uses `caches.default`; private/admin responses use `private, no-store`.
- When an image leaves `public` (PATCH visibility, collection visibility cascade, or DELETE while previously public), handlers must `await purgeImageCaches` with the current `thumbnailCacheVersion`.
- **Cache API keys carry no query string.** `imageCacheKey(request, kind, id)` builds `/api/<kind>/<id>` and strips `search`/`hash`, so one image owns exactly one entry per kind regardless of the caller's `?v=`, `?share=`, or any other parameter. Consequences: (a) anonymous callers cannot mint unbounded cache entries; (b) the only way to invalidate is `purgeImageCaches`, so every path that changes bytes or access level must purge; (c) `purgeImageCaches` also deletes the legacy current-`?v=` variant so entries written before this invariant existed are still covered by an upgrade.
- Media responses rely on the Cache API alone: `Cache-Control` stays `public, max-age=31536000, immutable` (public) or `private, no-store` (non-public), and `cdn-cache-control` is **not** sent. Production measurement showed the CDN layer never cached these (`cf-cache-status: DYNAMIC`), so that header only implied a second, unpurgeable cache tier.
- Upload AI tags run after the `201` response via `waitUntil`: write meta with `tags: []` first, then generate tags, put meta, and `patchIndexItem`. Batch tag/index patches run sequentially because R2 has no compare-and-swap. AI failure must not fail the upload. Empty tags may remain until backfill or a later background success.
- Tag backfill is a conditional write, not a whole-object overwrite: it re-reads the latest meta before persisting and writes only `tags`. If `visibility`, `collectionIds`, or `hidden` changed while tags were being generated, that image is skipped and logged instead of being restored to the stale snapshot (which would silently re-publicize a private image and drop a rotated `shareTokenHash`).
- Tag backfill patches index items incrementally; it deletes `meta/_index.json` only when an index patch fails (forcing the next list rebuild).
- `public/_headers` owns the response-header contract: `/*` carries the four security headers (`nosniff`, `Referrer-Policy`, `X-Frame-Options`, `Permissions-Policy`); `/assets/*` adds `Cache-Control: public, max-age=31536000, immutable` because Vite output filenames are content-hashed; the hash-less root images (`/*.avif`, `/*.webp`, `/bg.jpg`, `/bg-mobile.jpg`, `/starfield-bg.jpg`) get `Cache-Control: public, max-age=604800` only — never `immutable`, or a returning visitor keeps the old bytes after an image swap. HTML still has **no** CSP and **no** HSTS — do not claim otherwise in docs or tests.
- Security-relevant events go through `_shared/log.js` (`logInfo` / `logWarn` / `logError`), never bare `console.*`: `auth_login_ok`, `auth_login_failed`, `auth_rate_limited`, `auth_rate_store_unavailable`, `share_read`, `share_read_denied`, `share_rotated`, `share_revoked`, `purge`, `health_denied`. Their fields are limited to ids, counts, reasons, and timings (`requestId`, `imageId`, `reason`, `urlCount`, `versionedThumb`, `ms`).
- Log lines never contain request URLs or request headers. Passwords, admin tokens, and share tokens are never passed as fields; `REDACTED_KEYS` (`password` / `token` / `authorization` / `cookie` / `share` / `secret` / `signature` / `apikey`, case-insensitive) replaces matching values with `[redacted]`, and `log()` never throws. The full logging standard lives in `quality-guidelines.md` §Observability contract — it applies to every handler, so it is not duplicated here; this contract only pins the access-related events and their field limits.

### 4. Validation & Error Matrix

| Condition | Result |
|---|---|
| Missing, expired, or tampered token | Unauthenticated / protected API `401` |
| Token signed under a different `ADMIN_TOKEN_VERSION` | Unauthenticated |
| Cookie without header token | Unauthenticated |
| Wrong admin password, still inside the rate window | `401` |
| Login attempts over the per-IP limit | `429` with `Retry-After: 60` |
| Non-numeric `limit` on `GET /api/images` | `200`; page size falls back to `24` (never an empty page) |
| Unknown `cursor` on `GET /api/images` | `400` `{ "error": "Invalid cursor" }` |
| Invalid PATCH visibility | `400` |
| Non-boolean PATCH hidden | `400` |
| Anonymous private/unlisted metadata or media | `404` |
| Authenticated private media | `200`, `Cache-Control: private, no-store` |
| Public media | `200`, immutable public cache headers |
| Unlisted image without a stored thumbnail, opened through `?share=` | `200` — the Image Resizing fallback carries `share=` |
| Non-public thumbnail fallback | `private, no-store`, no `cf.cacheEverything` / long `cacheTtl` |
| Backfill runs while the admin edits the image | `tags` written only if `visibility` / `collectionIds` / `hidden` are unchanged; otherwise skipped and logged |
| `/assets/*` response | `Cache-Control: public, max-age=31536000, immutable` from `public/_headers` |
| Upload succeeds, AI tags fail | `201` with `tags: []` (or empty); image still listable |
| Public → private / delete public | Meta/ACL deny anonymous; Cache API entries for raw/thumb/current `?v=` purged |

### 5. Good/Base/Bad Cases

- Good: restore the token from `sessionStorage`, validate it through `GET /api/auth`, then fetch only intersecting private thumbnails with `x-admin-token`.
- Good: open private PhotoSwipe with the thumbnail first, then replace that single slide after the authenticated original resolves.
- Good: `public A → private collection B → public C` navigates `A ↔ B ↔ C`; activating B alone sends the authenticated original request.
- Good: after public→private, call `purgeImageCaches(request, id, { thumbnailVersion: thumbnailCacheVersion(meta) })`.
- Good: LRU-evicted private thumbs re-intersect and reload via `onImageError` → re-arm observer.
- Base: historical metadata without visibility remains private.
- Base: historical metadata without `hidden` is not blurred; a legacy aggregate index missing the field is rebuilt once from per-image metadata.
- Base: unset `ADMIN_TOKEN_VERSION` keeps signing payload as bare `expiresAt`.
- Bad: storing the password or token in `localStorage` outlives the requested tab session.
- Bad: putting the admin token in a URL leaks it to history and logs.
- Bad: letting PhotoSwipe follow a protected raw URL directly opens an unauthenticated request; programmatic object-URL opening is required.
- Bad: prefetching every protected thumbnail or original on mount defeats browser lazy loading and causes a request burst.
- Bad: filtering `orderedLinks()` or `children` by `data-shareable` makes protected/collection images disappear from previous/next navigation.
- Bad: clearing only `resolvedSrc` on blob error after LRU eviction without re-arming load leaves permanent empty tiles.
- Bad: awaiting AI tagging before returning `201` couples upload latency to Workers AI.

### 6. Tests Required

- Assert login returns a token without `Set-Cookie`; cookie-only requests do not authenticate.
- Assert a rate-limited login returns `429` with `Retry-After: 60`, while a wrong password inside the window still returns `401`.
- Assert `GET /api/images?limit=abc` returns the default page size instead of an empty page, and an unknown `cursor` returns `400` rather than restarting at page 1.
- Assert the thumbnail fallback for a missing thumbnail preserves `?share=`, forwards only `x-admin-token`, and attaches no `cf.cacheEverything` for non-public images.
- Assert the store uses `sessionStorage`, never `localStorage`, and stores no password field.
- Assert anonymous lists filter private/unlisted entries and private metadata/raw/thumbnail return `404`.
- Assert header-authenticated private media returns `private, no-store`; public media remains immutable.
- Assert protected thumbnails keep a sized placeholder and do not fetch until intersecting the viewport.
- Assert a protected thumbnail is reused after a Masonry redraw and its object URL is revoked when the item leaves the list boundary.
- Assert authenticated thumbnail LRU never holds more than 40 live object URLs; eviction revokes blobs.
- Assert simultaneous thumbnail redraws share one request, no more than six requests run at once, and an aborted queued request never starts.
- Assert `ImageMedia` re-arms loading after a revoked-blob error so in-view cards can re-fetch.
- Assert mixed public/protected cards preserve Masonry visual order, protected neighbors expose only thumbnail/placeholder sources, and `data-shareable` does not remove them from navigation.
- Assert activating a protected slide aborts the previous request, decodes one authenticated object URL, then replaces the current image source without rebuilding; close revokes it.
- Assert `hidden` round-trips through per-image metadata and the aggregate index without changing visibility.
- Assert `tokenPayload` / create / verify honor `ADMIN_TOKEN_VERSION` and legacy unset mode.
- Assert `purgeImageCaches` targets the canonical `imageCacheKey` entries for raw, thumb, and large, plus the legacy current-`?v=` variant.
- Assert `?v=<random>`, `?foo=1`, and no-query requests for the same image resolve to one single cache key.
- Assert public media sends `Cache-Control: public, max-age=31536000, immutable` and no `cdn-cache-control`; non-public media stays `private, no-store` and never touches the edge cache.
- Assert upload path does not require tags before `201`; backfill patches index without always deleting `_index.json`.
- Assert backfill never overwrites `visibility` / `collectionIds` / `hidden` and preserves `shareTokenHash` when the image is edited mid-run.
- Assert `public/_headers` keeps the four `/*` security headers, declares `/assets/*` immutable caching, and gives the hash-less root images `max-age=604800` (never `immutable`); no CSP or HSTS is claimed.
- Assert the access-related events (`auth_login_ok` / `auth_login_failed` / `auth_rate_limited` / `share_read` / `share_read_denied` / `share_rotated` / `share_revoked` / `purge` / `health_denied`) fire at the documented level when their path runs. The redaction/truncation/never-throw half is already pinned by `functions/_shared/log.test.js`.
- Assert batch uploads return per-item results, preserve successful siblings after one failure, and retain the legacy single-upload response.
- Run `pnpm check` and `pnpm build` (or equivalent `node --test` + `vue-tsc` + `self-check` when pnpm is unavailable).

### 7. Wrong vs Correct

#### Wrong

```ts
localStorage.setItem("password", password)
```

#### Correct

```ts
const { token } = await login(password)
sessionStorage.setItem("lucia_admin_token", token)
await fetch(url, { headers: { "x-admin-token": token } })
```

#### Wrong

```ts
await fetchEveryPrivateThumbnailOnMount()
await fetch(image.rawUrl)
openPhotoSwipe()
```

#### Correct

```ts
observe(placeholder, () => fetchPrivateThumbnailWithToken())
openPhotoSwipeInVisualOrder({ preload: [0, 1] })
onSlideChange(async (image) => {
  if (image.isPublic) return
  const original = await fetchPrivateOriginalWithToken(image)
  replaceCurrentSource(image.id, original)
})
```

#### Wrong

```ts
onScopeDispose(() => URL.revokeObjectURL(image.authenticatedThumbnailUrl))
```

#### Correct

```ts
image.authenticatedThumbnailUrl ??= await loadAuthenticatedThumbnail(image, url, token, signal)
// Global LRU may revoke; store also calls releaseAuthenticatedThumbnails when the item leaves the list.
// ImageMedia on error: clear authenticatedThumbnailUrl, re-arm IntersectionObserver, re-fetch when visible.
```

#### Wrong

```js
// Downgrade visibility without purging edge cache
await env.IMAGE_BUCKET.put(metaKey, JSON.stringify(meta))
```

#### Correct

```js
await env.IMAGE_BUCKET.put(metaKey, JSON.stringify(meta))
if (previousVisibility === "public" && imageVisibility(meta) !== "public") {
  await purgeImageCaches(request, meta.id, { thumbnailVersion: thumbnailCacheVersion(meta) })
}
```

#### Wrong

```js
tags = await generateTags(...) // blocks 201
return json({ image: publicMeta(meta) }, 201)
```

#### Correct

```js
// meta.tags = []; R2 put; index upsert; then:
waitUntil?.(fillTagsInBackground(env, meta, thumbnailBuffer))
return json({ image: publicMeta(meta) }, 201)
```
