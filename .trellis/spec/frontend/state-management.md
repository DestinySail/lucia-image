# State Management

> How state is managed in this project.

---

## Overview

Pinia owns cross-route gallery, collection, authentication, pagination, and upload-session state. Component-only dialogs, observers, and PhotoSwipe lifecycle state stay local to their Vue component/composable.

---

## State Categories

- URL state owns the selected image route and share token.
- Pinia owns the currently loaded image page(s), cursor/total, active collection, authenticated scope, and upload history.
- Components own ephemeral presentation state such as open dialogs, selection gestures, scroll direction, and pending confirmations.

---

## When to Use Global State

Keep state in Pinia when upload/admin/gallery routes must share it or when retaining it avoids a redundant server request. Do not move DOM objects, observers, or modal state into the store.

---

## Server State

`images` is a route-local server-state snapshot keyed by `{ authenticated, collectionId, search }`. Gallery route entry may reuse it only when that descriptor matches exactly and `listStale` is false. Explicit refresh, authentication changes, collection/search changes, or filter-sensitive metadata mutations force a fresh `/api/images` request.

Successful uploads are inserted into `sessionImages` immediately. They are also prepended to `images` only when the current snapshot is a fresh authenticated root album; filtered or unknown snapshots are marked stale instead. Cursor pagination continues from the retained snapshot.

---

## Common Mistakes

- Reusing a list across authentication, collection, or search scopes can expose the wrong album contents.
- Prepending a new private image into a filtered collection/search result makes the list locally inconsistent.
- Re-fetching the unchanged authenticated root album after upload discards Blob thumbnail ownership and creates avoidable layout/network churn.
