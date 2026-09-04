# Implementation Plan

## 1. Lock public seams with regression checks

- Add focused API tests for legacy single upload, indexed batch upload, one index write per batch, original filenames, partial failure cleanup, and successful sibling persistence.
- Extend gallery-loading tests for thumbnail request deduplication, bounded concurrency, abort-before-start, and existing LRU eviction/reload.
- Add a small store/list-descriptor check at the narrowest existing runnable seam; do not introduce a component test framework.

## 2. Implement one-commit batch upload API

- Parse legacy and indexed batch forms in `functions/api/images/index.js`.
- Validate every item with the existing MIME/size/signature rules.
- Persist independent item objects concurrently with per-item cleanup.
- Merge successful `projectImage` records into the aggregate index once per request.
- Preserve original display names and keep UUID R2 keys.
- Keep background tag generation and missing-index recovery.

Rollback point: legacy single upload tests must remain green before frontend adoption.

## 3. Move browser upload orchestration to bounded sequential batches

- Reuse the current preprocessing functions and progress rows.
- Prepare and submit batches of three for local files and URL transfers through one shared store path.
- Correlate server success/errors to existing progress items.
- Prepend successful results immediately; stop later batches on expired authentication.
- Do not change `AdminPanel.vue` template or styles.

## 4. Reuse compatible album state

- Track the authentication/collection/search descriptor of the current list in the Pinia store.
- Reuse only exact, non-stale matches on route return.
- Force server reload for explicit refresh, auth changes, new filters, and stale/incompatible mutations.
- Preserve cursor, total, and selection behavior.

## 5. Bound and deduplicate private thumbnail work

- Add a fixed-concurrency queue behind `loadAuthenticatedThumbnail`.
- Deduplicate concurrent requests for the same image.
- Preserve abort handling, Blob URL ownership, the 40-entry LRU, and error re-arming.

## 6. Full compatibility verification

Run:

```powershell
pnpm test
pnpm check
pnpm build
git diff --check
```

Then run a local Pages smoke test using the existing R2 binding configuration and verify in a real browser:

- six-file upload with one forced failure,
- forced gallery refresh contains every successful ID,
- returning upload -> gallery avoids a redundant compatible list request,
- scrolling 24 -> 48 -> 72 preserves position and request counts,
- public/private/unlisted images and mixed PhotoSwipe order,
- collection add/remove/visibility, hidden toggle, share rotation/revoke, and deletion.

## Review gates before implementation

- User approves `prd.md`, `design.md`, and `implement.md`.
- Run `task.py validate` and confirm the task is ready.
- Start the task only after approval; do not deploy or push as part of this scope.

## Verification record

- `pnpm check`: passed (38 tests, Vue type-check, project self-check).
- `pnpm build`: passed; only the existing dependency annotation warning from `@vueuse/core` was emitted.
- `git diff --check`: passed.
- Local Pages + isolated R2 smoke: admin login `200`, three-image batch persisted/listed, anonymous list excluded all private uploads, authenticated thumbnail returned `private, no-store`, collection filtering returned the assigned image, and cleanup returned the album to zero images.
- In-app browser smoke: welcome, gallery, and upload-login routes rendered with no console warnings/errors; templates and styles were unchanged.
