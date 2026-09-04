# Image Access Contract

## Scenario: Tab-scoped administration and mixed visibility

### 1. Scope / Trigger

Use this contract when changing authentication, image visibility, public listing, private media rendering, or edge caching. Authorization is enforced by Pages Functions; UI hiding is never sufficient.

### 2. Signatures

- `POST /api/auth` with `x-admin-password` returns `{ ok: true, token: string }`.
- `GET /api/auth` with `x-admin-token` returns `{ authenticated: boolean }`.
- Admin token format: `` `${expiresAt}.${hex(HMAC_SHA256(ADMIN_PASSWORD, tokenPayload))}` `` where `tokenPayload(expiresAt, env)` is `ADMIN_TOKEN_VERSION.trim() + "." + expiresAt` when `env.ADMIN_TOKEN_VERSION` is a non-empty string, otherwise just `expiresAt` (legacy-compatible).
- Optional secret/env: `ADMIN_TOKEN_VERSION` — changing it invalidates all outstanding admin tokens without changing the password.
- `ImageItem.visibility: "private" | "public" | "unlisted"`.
- `ImageItem.hidden?: boolean` is a presentation flag independent from visibility.
- `PATCH /api/images/:id` accepts `{ visibility?, hidden?, tags?, collectionIds?, share? }`; `hidden`, when present, must be boolean.
- `POST /api/images` (admin) accepts the legacy single `image` form or a `manifest` batch of 1–3 indexed image/thumbnail fields. Legacy success returns `{ image, tagsWarning }`; batch success/partial success returns `{ images: [{ clientId, image, tagsWarning }], errors: [{ clientId, error }] }` with `201` when any item succeeds.
- `thumbnailCacheVersion(meta)` → `String(meta.thumbnailSize || meta.uploadedAt || meta.id || "")` — same value as `thumbnailUrl` `?v=`.
- `purgeImageCaches(request, id, { thumbnailVersion? })` deletes Cache API entries for `/api/raw/:id`, `/api/thumb/:id`, and `/api/thumb/:id?v=<version>` when version is provided.
- `usePhotoSwipeGallery(gallery, onClose?, onChange?)`, where `onChange(id, protectedImage)` fires for the active visual-order slide.
- `replaceCurrentSource(id, objectUrl)` updates only the currently active protected slide and returns `false` when the user has already navigated away.

### 3. Contracts

- The password is used for one request only and is never stored.
- The signed token is stored at `sessionStorage["lucia_admin_token"]`; closing the tab removes the browser session, while reloads and same-tab navigation retain it. Never use `localStorage` for the token or password.
- No admin cookie is set or accepted. Protected metadata and media requests send `x-admin-token`.
- A private `<img>` cannot attach custom headers, so `ImageMedia` keeps a sized non-`img` placeholder until it intersects the viewport, then fetches the bytes with the token and renders an object URL.
- A completed private thumbnail object URL belongs to `ImageItem.authenticatedThumbnailUrl`, not to one Masonry component instance. `ImageMedia` aborts only an in-flight request on cleanup; the store revokes completed URLs when an item leaves the list, the list is replaced, or the admin logs out.
- Authenticated thumbnail object URLs are globally LRU-capped (`AUTH_THUMB_LIMIT = 40` in `gallery-loading.ts`). Eviction revokes the blob and deletes `authenticatedThumbnailUrl`. When the `<img>` errors after eviction, `ImageMedia` must clear the stale field, re-arm IntersectionObserver, and allow a re-fetch — not leave an empty card forever.
- Authenticated thumbnail fetches are globally capped at six concurrent requests and deduplicated per `ImageItem`. Each component owns an abort subscription; abort the shared request only after every subscriber has left, and never start a queued request whose subscribers already aborted.
- Logged-in PhotoSwipe uses one complete data source in current Masonry visual order, including public, private, unlisted, and collection-owned cards. `data-shareable` controls public link/download actions only; it must never filter previous/next navigation.
- Protected slide item data uses only an already-authorized `blob:` thumbnail (or a safe data placeholder) as `src`/`msrc`; it must never expose the protected raw URL to PhotoSwipe's neighbor loader.
- PhotoSwipe sets `preload: [0, 0]`. On `change`, only the active protected image is fetched once with `x-admin-token`, decoded as an object URL, and applied to the current image element in place so PhotoSwipe does not rebuild or flash the slide.
- Before switching, the previous protected content resets to its thumbnail. Switching, closing, or unmounting aborts the old original request and revokes its object URL. Protected originals are never prefetched on scroll, hover, or as adjacent slides.
- `hidden` only blurs the gallery card and controls the eye icon. It never changes listing authorization, collection membership, share behavior, or PhotoSwipe access.
- Missing/invalid visibility normalizes to `private`. Anonymous lists contain only `public` images.
- Authorization runs before Cache API lookup. Only public media uses `caches.default`; private/admin responses use `private, no-store`.
- When an image leaves `public` (PATCH visibility, collection visibility cascade, or DELETE while previously public), handlers must `await purgeImageCaches` with the current `thumbnailCacheVersion`. Purge covers no-query URLs plus the **current** `?v=` only; historical version query strings cannot be enumerated and may remain until TTL (ACL still applies when the Function runs).
- Upload AI tags run after the `201` response via `waitUntil`: write meta with `tags: []` first, then generate tags, put meta, and `patchIndexItem`. Batch tag/index patches run sequentially because R2 has no compare-and-swap. AI failure must not fail the upload. Empty tags may remain until backfill or a later background success.
- Tag backfill patches index items incrementally; it deletes `meta/_index.json` only when an index patch fails (forcing the next list rebuild).

### 4. Validation & Error Matrix

| Condition | Result |
|---|---|
| Missing, expired, or tampered token | Unauthenticated / protected API `401` |
| Token signed under a different `ADMIN_TOKEN_VERSION` | Unauthenticated |
| Cookie without header token | Unauthenticated |
| Invalid PATCH visibility | `400` |
| Non-boolean PATCH hidden | `400` |
| Anonymous private/unlisted metadata or media | `404` |
| Authenticated private media | `200`, `Cache-Control: private, no-store` |
| Public media | `200`, immutable public cache headers |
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
- Assert `purgeImageCaches` targets raw, thumb, and `thumb?v=` with the current version helper.
- Assert upload path does not require tags before `201`; backfill patches index without always deleting `_index.json`.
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
openPhotoSwipeInVisualOrder({ preload: [0, 0] })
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
