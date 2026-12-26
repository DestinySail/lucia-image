# Component Guidelines

> How components are built in this project.

---

## Overview

Most component conventions are still documented next to their features. The gallery pagination contract below is active because it coordinates the view, Masonry component, store, and media card lifecycle.

---

## Gallery Pagination and Masonry Contract

- `GalleryView` owns the dedicated `.gallery-body` scroll container and passes that exact element to `GalleryGrid`.
- `GalleryGrid` accepts `scrollContainer?: HTMLElement | null`, passes it to `MasonryWall`, and emits `layoutComplete` from Masonry's `redraw` event.
- Pagination is allowed only when the sentinel intersects, another page exists, no append is pending, and the latest user scroll direction is downward.
- Persist the latest sentinel intersection state and re-check it from both the observer callback and the scroll callback. An observer installed while the sentinel is already intersecting will not fire again merely because scroll direction changes.
- Disconnect the pagination observer before appending. Reconnect it only after Masonry reports the resulting layout complete; if the result does not change the item count, finish the pending cycle directly.
- Consume the downward intent when a page starts and reset it with `lastScrollTop` after layout completion so Masonry's programmatic scroll restoration cannot chain another page.
- Clicking back to top must set the direction state to non-downward before starting smooth scrolling.
- Do not restore `scrollTop` with a one-frame `requestAnimationFrame`; Masonry's `scroll-container` support owns append-time position preservation.

```vue
<GalleryGrid
  :scroll-container="galleryBody"
  @layout-complete="handleLayoutComplete"
/>
```

```ts
if (!shouldLoadMore({ intersecting, hasMore, loading, scrollingDown })) return
observer.disconnect()
await loadImages({ append: true })
```

Required regression coverage:

- Scrolling through 24, 48, and 72 items adds exactly one cursor request per page and preserves the current `scrollTop`.
- Clicking back to top adds no cursor request.
- Masonry redraw reuses completed authenticated thumbnail URLs instead of fetching them again.
- Authenticated thumbnail object URLs are LRU-capped (40). After eviction, scrolling a private card back into view must re-fetch (ImageMedia re-arms observer on img error); do not leave permanent empty placeholders.

---

## Collection Membership and Mixed Viewer Contract

- `GalleryManager` owns target collection choice and submits only the membership delta through `updateImagesSequential`; generic tag/visibility editing must not duplicate collection controls.
- `GalleryGrid` receives collection definitions as typed props and derives visible membership badges from `image.collectionIds`; it never writes store state.
- Already-member images produce no PATCH. A target collection with any opposite-visibility membership conflict is disabled before submission; the Worker handler remains the final trust boundary.
- Adding members keeps the current list/filter instead of silently navigating into the target collection. Removing from the active collection reloads that filter so removed cards disappear.
- PhotoSwipe navigation is the complete rendered visual order, not the `data-shareable` subset. Protected items use authorized thumbnail/placeholder sources and fetch only the active original; `preload: [0, 1]` preloads only the next public slide in the forward direction while protected neighbors expose only authorized thumbnails or placeholders.

Required regression coverage:

- `public A / private collection B / public C` navigates `A ↔ B ↔ C`; B is fetched with `x-admin-token` only when active.
- A selection containing an existing target member patches only missing members and displays the existing count before saving.
- Management cards expose collection names without introducing a store dependency inside `GalleryGrid`.

---

## Component Structure

<!-- Standard structure of a component file -->

(To be filled by the team)

---

## Props Conventions

<!-- How props should be defined and typed -->

(To be filled by the team)

---

## Styling Patterns

<!-- How styles are applied (CSS modules, styled-components, Tailwind, etc.) -->

(To be filled by the team)

---

## Accessibility

<!-- A11y requirements and patterns -->

(To be filled by the team)

---

## Common Mistakes

- Observing the load sentinel without checking direction allows layout movement and smooth upward scrolling to trigger pagination.
- Re-arming the observer before Masonry redraw finishes can chain multiple page requests.
- Keeping authenticated thumbnail URLs in a Masonry card's component-local lifecycle causes every redraw to revoke and download old thumbnails again.
- Reusing `data-shareable` as a PhotoSwipe navigation filter skips private and private-collection cards even though the logged-in list contains them.
- Hiding collection membership inside the generic batch editor makes existing members invisible and encourages redundant full-array writes.
