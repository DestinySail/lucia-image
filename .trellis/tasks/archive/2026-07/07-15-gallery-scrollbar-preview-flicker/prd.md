# 优化图库滚动条并消除详情闪烁

## Goal

重新设计图库滚动条，并修复 PhotoSwipe 图片加载完成后的二次闪烁。

## Requirements

- Restyle the native `.gallery-body` scrollbar for the existing dark galaxy theme in Chromium/WebKit and Firefox without adding a custom scroll component or dependency.
- Keep the scrollbar narrow, preserve the stable gutter, and provide a clear hover state without changing gallery layout or scroll behavior.
- For protected images, keep the authorized thumbnail visible while the original is fetched exactly once with `x-admin-token`.
- Decode the fetched original before swapping it into the open PhotoSwipe slide, and update the current image in place instead of rebuilding slide 0.
- Preserve the existing public-image PhotoSwipe path, toolbar actions, zoom, close behavior, request abort, and object-URL cleanup.

## Acceptance Criteria

- [x] The gallery scrollbar uses a subtle themed track and rounded thumb in Chromium/WebKit, with a matching thin Firefox fallback and an obvious hover state.
- [x] The scrollbar does not cause a width jump or alter infinite-scroll behavior.
- [x] Opening a protected image shows its thumbnail immediately and sends only one authenticated original-image request.
- [x] After the original decodes, the current PhotoSwipe image changes source without removing/recreating the slide or producing a second flash.
- [x] Closing during loading still aborts the request and all protected object URLs are revoked.
- [x] `pnpm check`, `pnpm build`, and the focused browser verification pass.

## Notes

- Component map: `main.css` owns native scrollbar visuals; `GalleryView.vue` owns authenticated fetch and pre-decode; `usePhotoSwipe.ts` owns the in-place source swap.
- No new component, prop, emit, or dependency is required.
