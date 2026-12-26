# Image Organization Contract

## Scenario: Tags, flat collections, and collection visibility

### 1. Scope / Trigger

Use this contract when changing tags, collection membership/visibility, collection filtering, or `meta/_index.json`. These fields cross Vue, Cloudflare Workers handlers, per-image metadata, and the R2 aggregate index.

### 2. Signatures

- `PATCH /api/images/:id` with `{ tags?: string[], collectionIds?: string[], visibility?: ImageVisibility }`.
- `POST /api/collections` with `{ name: string, visibility: "private" | "public" }`.
- `PATCH /api/collections` with `{ id: string, name?: string, visibility?: "private" | "public" }` returns `{ collection, updated }`; `updated` counts member metas rewritten in this request.
- `DELETE /api/collections` with `{ id: string }`.
- A collection entry may carry an internal `cascadePending: true` flag in `collections/_index.json`. It is not exposed to clients and means "the visibility change was accepted but at least one member meta is not rewritten yet".
- `GET /api/images?collection=<id>&search=<text>&cursor=<id>&limit=<n>`.
- `ImageCollection = { id, name, visibility, createdAt }`.
- `projectImage(meta)` produces the single shared list/detail/index projection.
- `isImageIndex(items)` accepts an index only when every item has `name: string`, `uploadedAt: string`, `collectionIds: string[]`, a normalized `visibility`, and `hidden: boolean`.

### 3. Contracts

- Tags are trimmed, case-insensitively deduplicated, at most 20, and at most 30 Unicode characters each.
- Collection names are trimmed, case-insensitively unique, non-empty, and at most 60 Unicode characters.
- Collection IDs must exist; an image may contain at most 100 IDs.
- Images inherit collection visibility. One image may belong to several collections only when every collection has the same visibility.
- Changing collection visibility validates **all** shared memberships first (nothing is written when that check fails), then persists the intent (the collection entry plus `cascadePending: true`) **before** rewriting member metadata. Member writes are idempotent target-value overwrites, so re-sending the same `PATCH` after a partial failure converges; `cascadePending` is cleared only when every member succeeded.
- Member metadata reads and writes are batched (20 objects per batch, concurrent inside a batch) instead of serialized, and the aggregate index is indexed by key once instead of per-entry linear scans.
- A member write must be persisted to R2 **before** its in-memory aggregate-index entry is updated. Updating the index first makes a failed write invisible to later retries, because the index pre-filter would skip the still-stale image.
- A partially applied visibility cascade returns `500` with `{ error: "Collection visibility partially applied", collection, updated, failed }`; it must never return success. A partially applied collection deletion returns `500` with `{ ok: false, error: "Collection removal incomplete", failed }` and **keeps the collection entry**, so re-sending the `DELETE` finishes the cleanup instead of leaving dangling membership.
- Image writes update `meta/{id}.json` and `meta/_index.json`. List requests read the R2 aggregate index on every request; no isolate-local list cache is allowed.
- Runtime rebuilds, upload upserts, single-image responses, and `scripts/rebuild-r2-index.mjs` must all use `projectImage`; do not maintain a second hand-written projection.
- `readIndex` treats an incomplete legacy index as missing. List requests rebuild it from per-image meta, while collection mutation paths fall back to scanning per-image meta instead of trusting missing membership fields.
- Browser uploads use sequential batches of at most three images. Each batch may write its independent media/meta objects concurrently, but it commits all successful `projectImage` entries to `meta/_index.json` once; concurrent batch requests can still overwrite the shared aggregate index.
- The batch UI exposes collection membership before saving. Adding to a collection sends only images missing the target ID, preserves same-visibility memberships, blocks mixed-visibility targets before submission, and never auto-navigates away from the current list.

### 4. Validation & Error Matrix

| Condition | Result |
|---|---|
| Missing admin token | `401` |
| Invalid JSON, name, visibility, tags, or IDs | `400` |
| Unknown collection ID | `400` |
| Duplicate collection name | `409` |
| Mixed-visibility collection membership | `409` |
| Collection visibility conflicts through a shared member | `409` (nothing written: no intent, no member meta) |
| One member meta write fails during a visibility cascade | `500` with `updated` / `failed`; intent already persisted with `cascadePending`, retry converges |
| One member meta write fails during a collection deletion | `500` with `failed`; the collection entry is kept so a retry finishes the cleanup |
| Missing image or collection | `404` |
| Aggregate index missing membership/access fields | Treat as missing; rebuild or scan per-image meta |
| Selected image already belongs to the target collection | No PATCH for that image |

### 5. Good/Base/Bad Cases

- Good: adding a private image to a public collection atomically returns it as public and the next filtered list shows it.
- Good: selecting three images where one is already a member produces two sequential PATCH requests and reports `1/3` already joined.
- Good: uploading six images produces two sequential browser requests and two aggregate-index commits; an item failure preserves and indexes its successful siblings.
- Base: missing historical `collectionIds` becomes `[]`; missing collection visibility becomes `private`.
- Base: an old or manually rebuilt aggregate index without membership/access fields is ignored and rebuilt from `meta/{id}.json`.
- Bad: combining a private and public collection on one image creates contradictory authorization.
- Bad: a five-minute module cache can serve stale memberships from another Cloudflare isolate.
- Bad: a standalone rebuild script omits `collectionIds`; the UI then looks empty and a later full-array PATCH can erase real per-image membership.

### 6. Tests Required

- Assert create collection -> assign image -> filtered list sees the member -> delete collection removes membership.
- Assert collection visibility is inherited and mixed visibility returns `409`.
- Assert a second list request observes a changed aggregate index without manual invalidation.
- Assert batch updates are sequential, preserve failures, expose pending progress, and have a no-write cancel action.
- Assert `projectImage` is shared by runtime and the maintenance rebuild script, and incomplete indexes are rejected/rebuilt.
- Assert collection add planning reports already/conflicting counts and emits only the missing membership updates.
- Assert a three-image upload preserves original display names, writes the aggregate index once, cleans only failed items, and keeps the legacy single-image request shape.
- Assert a partial visibility cascade reports `updated`/`failed`, persists the intent first, and converges on retry.
- Assert a partial collection deletion keeps the collection so a retry converges.
- Assert member reads run concurrently but never exceed the batch size, and that a rename without a visibility change touches only `collections/_index.json`.
- Run `pnpm check` and `pnpm build`.

### 7. Wrong vs Correct

#### Wrong

```ts
await Promise.all(ids.map((id) => patchImage(id, update)))
return cachedIndex
```

#### Correct

```ts
for (const id of ids) await patchImage(id, update)
return await readIndex(env)
```

#### Wrong

```js
// A second projection silently drops collection membership.
function publicMeta(meta) {
  return { id: meta.id, hidden: meta.hidden }
}
```

#### Correct

```js
import { projectImage } from "../functions/_shared/image-projection.js"
const item = projectImage(meta)
```
