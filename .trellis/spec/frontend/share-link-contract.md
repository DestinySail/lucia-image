# Share Link Contract

## Scope / Trigger

Apply this contract whenever code creates, verifies, propagates, rotates, or revokes an image share link. It covers the image API, R2 metadata, gallery routing, and the admin manager.

## Signatures

- `createShareToken(): string` returns 32 random bytes encoded as 64 lowercase hex characters.
- `hashShareToken(token: string): Promise<string>` returns a SHA-256 hex digest.
- `verifyShareToken(token: unknown, expectedHash: unknown): Promise<boolean>` rejects malformed input and compares fixed-length digests.
- `PATCH /api/images/:id` accepts `{ "share": "rotate" | "revoke" }` for admins only.
- `GET /api/images/:id?share=<token>` may read an unlisted image when the token matches.
- `/i/:id?share=<token>` fetches only that single metadata endpoint and renders `ImageDetail` directly.

## Contracts

- Rotation replaces every previous token, stores only `shareTokenHash` in per-image metadata, changes visibility to `unlisted`, and returns the plaintext token exactly once.
- Revocation deletes `shareTokenHash` and changes visibility to `private`.
- Changing visibility away from `unlisted` also deletes `shareTokenHash`.
- The aggregate image index and ordinary API metadata must never contain the token or its hash.
- Metadata, raw, and thumbnail URLs returned for shared access must preserve the `share` query parameter.
- Shared responses use `Cache-Control: private, no-store`; they must not enter public caches.
- The admin UI may copy the generated page URL but must not pretend it can recover a previously generated plaintext token.
- A tokenized share route must never call the gallery list endpoint, merge the image into gallery state, or render collection/batch controls.
- Images belonging to a collection cannot rotate or revoke a standalone share link; remove them from collections first.

## Validation & Error Matrix

| Input / state | Result |
|---|---|
| Valid 64-character token and matching hash | Unlisted image is readable |
| Missing, malformed, stale, or incorrect token | Respond as not found |
| Rotate without admin authorization | Unauthorized |
| Unsupported `share` action | Bad request |
| Revoke an existing link | Hash removed and image becomes private |
| Rotate twice | First token immediately stops working |
| Share action while image belongs to a collection | Conflict; collection visibility remains authoritative |
| Invalid tokenized page route | Single-page error; no gallery data is loaded |

## Good / Base / Bad

- Good: Generate a cryptographically random token, persist only its digest, and pass the token through every media URL.
- Base: Keep a permanent link until the owner explicitly regenerates or revokes it.
- Bad: Store plaintext tokens, put hashes in the aggregate index, log share URLs, or cache token-authorized responses publicly.

## Tests

`pnpm check` must prove token shape, tamper rejection, rotation invalidation, revocation, index non-leakage, access to metadata/raw/thumbnail, query propagation, private cache headers, and that the tokenized route branches before any gallery list request. `pnpm build` must also pass.

## Wrong vs Correct

```js
// Wrong: possession secrets become enumerable with the gallery index.
index.images[id].shareToken = token

// Correct: only per-image metadata keeps a one-way verifier.
imageMeta.shareTokenHash = await hashShareToken(token)
```

```js
// Wrong: the page opens, but raw and thumbnail requests lose authorization.
rawUrl: `/api/images/${id}/raw`

// Correct: preserve the same capability throughout the request chain.
rawUrl: `/api/images/${id}/raw?share=${encodeURIComponent(token)}`
```

```ts
// Wrong: a possession link boots the whole gallery before opening one image.
await store.loadImages()
await loadSingleImage(id)

// Correct: the route owns only the authorized image.
if (isTokenizedShare.value) await loadSharedImage()
else await loadGallery()
```
