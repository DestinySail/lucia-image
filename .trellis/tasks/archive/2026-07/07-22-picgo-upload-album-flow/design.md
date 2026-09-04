# Technical Design

## Problem statement

Make the web gallery feel immediate after upload and during navigation without sacrificing the server-enforced private/collection model.

## Fundamental constraints

- R2 object keys are independently writable; `meta/_index.json` is one shared last-write-wins object with no compare-and-swap.
- The current client deliberately creates concurrent upload requests, so per-request index read-modify-write is unsafe.
- Private thumbnails require an authenticated programmatic fetch and cannot use a plain `<img>` URL with the admin token.
- R2 remains the cross-device source of truth; browser memory may accelerate a tab but may not replace server authorization or persistence.

## Upload architecture

### Browser

`AdminPanel.vue` remains a pure input/presentation surface. `src/stores/images.ts` continues to own upload orchestration.

1. Normalize file/URL inputs through the existing validation rules.
2. Prepare dimensions and JPEG thumbnails with bounded concurrency.
3. Group prepared inputs into batches of at most three. This keeps the worst-case request below the current Cloudflare request-size envelope: three 25MB originals plus small thumbnails.
4. Send batches sequentially through one XHR per batch. Apply aggregate upload progress to each active item without changing the progress-row UI.
5. Map response entries back to progress rows, prepend successful images, and continue after item-level failures. Stop later batches on `401`.

### API contract

`POST /api/images` accepts both:

- the existing single form (`image`, optional `thumbnail`, `width`, `height`), and
- an indexed batch form with a small JSON manifest plus indexed image/thumbnail fields.

Batch response:

```json
{
  "images": [{ "clientId": "0", "image": { "id": "..." } }],
  "errors": [{ "clientId": "1", "error": "Upload failed" }]
}
```

The exact response keeps client identifiers outside `ImageItem`; they are transport correlation only.

### Server transaction order

1. Authenticate once and parse/validate every item at the trust boundary.
2. For each valid item, generate a UUID, keep `file.name` as display metadata, and keep the UUID-based R2 keys.
3. Persist each item's original, thumbnail, and meta concurrently. Clean up that item's keys if any write fails.
4. Collect successful `projectImage(meta)` values.
5. Read/rebuild the aggregate index once, merge every successful projection in upload order, and await one `writeIndex`.
6. If the index commit fails, delete `meta/_index.json`; the next list request rebuilds it from per-image metadata. Successful media uploads are not falsely reported as lost.
7. Schedule background tag generation per successful thumbnail. Tag patching retains the existing index-invalidating fallback.

Client batches are sequential, so normal application uploads cannot overlap aggregate commits. The documented single-admin ceiling remains; Durable Objects/D1 are deferred until true multi-writer concurrency exists.

## Album loading architecture

### Compatible in-memory reuse

The Pinia store records a compact list descriptor after a successful replacement load:

```ts
{ authenticated: boolean, collectionId: string, search: string }
```

`GalleryView` may reuse existing items only when the requested descriptor matches and the store has not been invalidated. The server remains authoritative for:

- first load,
- explicit refresh,
- login/logout scope transitions,
- different collection/search requests,
- mutations that cannot be represented safely in the current filtered list.

Upload responses update a compatible authenticated root list directly. Otherwise they update session history and mark gallery data stale.

### Protected thumbnail scheduling

Keep `loadAuthenticatedThumbnail` as the public seam. Internally:

- deduplicate in-flight work per image,
- queue network starts with a small fixed concurrency,
- skip queued work whose `AbortSignal` is already aborted,
- preserve the existing 40-entry Blob URL LRU and re-arm-on-error behavior.

No persistent browser cache, URL token, or relaxation of `private, no-store` is introduced.

## Component map

- `AdminPanel.vue`: unchanged upload inputs and progress/history rendering; no persistence logic.
- `stores/images.ts`: source of truth for upload batches, list descriptor/invalidation, progress, and immediate successful-record insertion.
- `GalleryView.vue`: composition surface that requests compatible reuse versus forced refresh while retaining the current Masonry/scroll contract.
- `ImageMedia.vue`: unchanged protected/public presentation contract; continues to call the shared thumbnail loader.
- `utils/gallery-loading.ts`: bounded/deduplicated protected-thumbnail work and existing LRU/list helpers.
- `functions/api/images/index.js`: trust-boundary validation, batch media persistence, one batch index commit, list behavior.
- `_shared/meta-index.js`: reuse existing read/rebuild/write/projection helpers; add only a batch merge helper if it reduces duplicated correctness logic.

No props/emits or template structure changes are required.

## Compatibility matrix

| Concern | Required behavior after change |
|---|---|
| Default upload | private, no collections, not hidden, no share token |
| Anonymous list/media | public only |
| Admin private media | header-authenticated, `private, no-store` |
| Collections | existing same-visibility and sequential mutation rules |
| Hidden | presentation flag only |
| Share links | revocable unlisted token flow unchanged |
| PhotoSwipe | visual order preserved; only active protected original fetched |
| Delete/downgrade | existing public cache purge remains |
| AI tags | background-only; failure never fails upload |
| UI | existing markup, styles, copy controls, and status surfaces |

## Failure handling

- Validation error: item-level error; no writes for that item.
- Partial R2 write: delete that item's original/thumbnail/meta keys and return its error.
- Aggregate index write failure: delete the index so the next list rebuilds from successful meta records.
- Network/parse failure: active batch items fail; later behavior follows existing error messaging.
- Authentication failure: logout and stop later batches.

## Rollback

- Frontend batching can revert to legacy single requests because the endpoint remains backward compatible.
- List reuse is isolated behind descriptor matching; removing it restores unconditional loads.
- Thumbnail queueing keeps the same exported loader API and can be removed without component changes.
