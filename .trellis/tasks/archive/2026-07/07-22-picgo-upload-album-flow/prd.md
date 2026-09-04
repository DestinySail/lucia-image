# PicGo-style upload and album loading

## Goal

Make uploads and gallery entry feel as immediate and reliable as PicGo's upload-to-album flow while preserving the existing Lucia Image UI and every collection, visibility, sharing, and protected-media behavior.

## Background

- PicGo uploads media first, then persists successful outputs to its album database and notifies the album view. Its local album reads that database rather than enumerating the remote image host.
- Lucia Image already uses `meta/_index.json` as a cloud album database, but `src/stores/images.ts:8,241,353` sends up to three independent upload requests while `functions/api/images/index.js:43-55` performs a read-modify-write of the same aggregate index for every request. Concurrent uploads can therefore overwrite one another in the index.
- Gallery pagination already loads 24 records at a time, begins 640px before the sentinel, preserves Masonry scroll state, and loads protected thumbnails 240px before visibility. These working contracts must be refined, not replaced.
- The product remains a single-user private gallery on Cloudflare Pages + R2. R2 is the source of truth; no browser-persistent private album database is introduced.

## Requirements

### R1. Preserve upload entry points and UI

- Keep the existing click-to-select, drag-and-drop, clipboard image, pasted URL, and multiline URL upload entry points.
- Keep the current upload card, progress rows, session history, copy controls, and all existing CSS/markup visually unchanged.
- Continue to reject unsupported formats, spoofed signatures, empty files, and files over 25MB at the server trust boundary.

### R2. PicGo-style upload-to-album transaction

- Preprocess files and write independent R2 image/thumbnail/meta objects concurrently in bounded batches.
- Commit all successful records from one bounded batch to `meta/_index.json` in one awaited aggregate-index write, after media/meta persistence completes.
- Process upload batches sequentially so two batches from this client never race on the aggregate index.
- Preserve legacy single-image `POST /api/images` compatibility.
- A failed item must clean up only its own partial objects. Successful siblings must remain uploaded, indexed, and returned.
- Preserve the original upload filename in image metadata and the album response while keeping collision-safe R2 object keys based on the generated image ID.

### R3. Immediate and truthful upload feedback

- Keep per-item pending/uploading/done/error feedback and surface partial failures without discarding successful items.
- Add each successful response to session history immediately and to the current compatible gallery list without a full list reload.
- Authentication failure stops later batches and returns the application to the existing logged-out state.
- Do not auto-copy a raw URL after upload: new images remain private by default, so an anonymously usable PicGo-style public URL does not exist until the user changes visibility or creates a share link.

### R4. Smooth album loading without weakening privacy

- Reuse an already-loaded Pinia gallery page when the route returns with the same authentication scope, collection, and search query and no mutation has invalidated it.
- Explicit refresh, login/logout scope changes, collection/search changes, and incompatible mutations must still fetch fresh server data.
- Keep cursor pagination, the dedicated `gallery-body` scroll root, downward-only load gating, 640px lookahead, and Masonry layout completion handshake.
- Deduplicate protected-thumbnail requests and cap their concurrent network work; keep the existing in-memory Blob URL LRU and its revoke/reload behavior.
- Private and unlisted responses remain `private, no-store`; no admin token or private-media access token may enter a URL, persistent browser storage, logs, or clipboard automatically.

### R5. Preserve organization and access semantics

- New uploads default to `visibility: "private"`, `collectionIds: []`, `hidden: false`, no share token, and background-generated tags.
- Anonymous lists continue to contain public images only.
- Collection membership, same-visibility enforcement, sequential collection mutations, collection visibility inheritance, hidden presentation, revocable share links, cache purging, and delete behavior must remain unchanged.
- Logged-in PhotoSwipe keeps the complete visual order, fetches only the active protected original, and never preloads adjacent private originals.
- Upload/index changes must continue to use `projectImage`; no second metadata projection is allowed.

### R6. Scope discipline

- Do not install the PicGo application or `s3-lls` plugin in this web project.
- Do not add AWS SDK credentials or replace the existing Cloudflare R2 binding.
- Do not add D1, Durable Objects, IndexedDB, a service worker, new UI controls, or a plugin system.

## Acceptance Criteria

- [ ] AC1: Uploading at least six valid images writes image/thumbnail/meta objects concurrently in bounded batches, performs exactly one aggregate-index commit per batch, and every successful ID remains present after a forced list reload.
- [ ] AC2: A batch containing one simulated R2 failure returns the successful siblings, removes the failed item's partial objects, indexes successful siblings once, and renders a per-item failure without aborting later valid items.
- [ ] AC3: Click, drag/drop, clipboard image, pasted URL, and multiline URL upload routes use the same batch persistence path and retain current progress/history UI.
- [ ] AC4: Uploaded records display the original filename, retain collision-safe R2 keys, and begin private/uncollected/unhidden/unshared.
- [ ] AC5: Returning from the upload route to an unchanged authenticated root gallery reuses compatible in-memory list/thumb state; explicit refresh or an auth/filter mismatch issues a fresh `/api/images` request.
- [ ] AC6: Protected thumbnail loads are deduplicated and never exceed the configured concurrency; LRU eviction still revokes Blob URLs and scrolling back can reload them.
- [ ] AC7: Existing pagination tests still prove one cursor request per page, stable scroll position, and no requests from back-to-top or Masonry redraw.
- [ ] AC8: Existing collection, visibility, hidden, share-link, public/private media, cache purge, deletion, and mixed PhotoSwipe checks all pass without UI snapshot/markup regressions.
- [ ] AC9: `pnpm check`, `pnpm build`, and `git diff --check` pass, followed by a real local Pages upload/list/network smoke test.

## Out of Scope

- Pixel-level PicGo UI imitation.
- Cross-device offline caching of private metadata or thumbnails.
- Automatic public-link copying for private uploads.
- Remote R2 bucket enumeration as the normal album source.
- Deployment, pushing, or changing Cloudflare secrets unless requested separately.
