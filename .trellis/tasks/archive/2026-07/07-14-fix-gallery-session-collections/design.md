# Design

## Data Flow

`GalleryManager select` → one store action updates the active collection and awaits `GET /api/images?collection=<id>` → store replaces `images` and derives the correct status → `GalleryGrid` rerenders.

`Collection create/edit dialog` → validate name + visibility → write collection index → sequentially synchronize current member metadata and aggregate image index.

`PATCH image collectionIds` → R2 per-image metadata + aggregate index → subsequent list request reads the aggregate index from R2 without isolate-local stale caching.

`Gallery upload click` → restore the signed token from the current tab's `sessionStorage` → Vue Router navigates to `/admin` → `AdminView` renders `AdminPanel` for authenticated users.

`/i/:id?share=:token` → fetch only `GET /api/images/:id?share=:token` → render the existing `ImageDetail` component → never call the gallery list endpoint.

## Boundaries

- The store remains the only owner of collection selection, image loading, authentication state, and status text.
- `GalleryManager` emits the selected collection through the store action instead of depending on a separate page watcher.
- Public gallery entry never redirects to login; authentication is checked only by the upload/admin route and protected APIs.
- The password is never persisted. The signed token is stored under one `sessionStorage` key and sent through the existing `x-admin-token` header.
- A tokenized share route owns a single image response and does not merge it into the gallery collection.
- Collection forms and destructive confirmations reuse the installed shadcn-vue `Dialog` primitives; no modal dependency is added.
- Batch selection remains temporary until the explicit save action. Cancel only resets client selection.
- Dialog-local pending state owns button loading/disabled behavior. Store actions return success/error data; dialogs close only after successful writes.

## Trade-offs

- Remove the five-minute module list cache. One R2 index GET per list request is acceptable for a single user under 10,000 images and avoids cross-isolate stale reads.
- Keep the existing `/admin` route instead of embedding a second uploader in the gallery.
- The chosen strict current-tab lifetime uses `sessionStorage`. This is more exposed to XSS than an HttpOnly cookie, so no HTML injection or third-party script is added, and the existing signed expiry remains enforced server-side.
- Tab closure removes the browser-held token and forces login on reopen. A copied token remains valid until its signed expiry; server-side instant close detection is intentionally out of scope because tab unload is not reliable.
- Reuse `ImageDetail` for the isolated share page; no second share application or component hierarchy is added.
- Collection visibility is stored on each collection and materialized onto image visibility so existing media authorization and cache invalidation remain the single enforcement path.
- Collection membership validation rejects mixed visibility for the same image. Collection visibility edits first validate every shared member against its other collections, then update members sequentially.
- Reuse the installed `Loader2Icon` and existing button variants; no global request framework or new loading abstraction is added.

## Rollback

Revert the single work commit; no schema migration or stored-data conversion is required.
