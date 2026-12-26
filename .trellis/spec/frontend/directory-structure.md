# Directory Structure

> Actual repository layout and module ownership boundaries.

---

## Layout

```text
src/
├── main.ts                  # Pinia/Router bootstrap; lazy-imports store only when a session token exists
├── App.vue                  # Root layout shell with persistent AppToaster live region
├── router.ts                # Lazy-loaded routes: `/`, `/i/:id`, `/admin`
├── types.ts                 # Frontend domain interfaces locked against backend ProjectedImage
├── assets/main.css          # Theme tokens, layout, responsive & reduced-motion styles
├── stores/images.ts         # Cross-route gallery, collection, auth, pagination, and upload state
├── views/
│   ├── GalleryView.vue      # Gallery stream, search/tag filters, tokenized share view, PhotoSwipe host
│   └── AdminView.vue        # Admin login/panel route wrapper
├── components/
│   ├── ui/                  # shadcn-vue (reka-ui) primitives (button, dialog, input, progress)
│   ├── GalleryGrid.vue      # MasonryWall wrapper, eager LCP window, lightbox sizing & metadata attributes
│   ├── GalleryManager.vue   # Collection CRUD, batch editing, uncopied share-link close guard
│   ├── ImageMedia.vue       # Public <img> / private blob placeholder with IO gating & draggable="false"
│   ├── ImageDetail.vue      # Tokenized single-image view (uses source="large", downloads rawUrl)
│   ├── AdminPanel.vue       # Upload dropzone/URL transfer, cancel & retry controls, session history
│   ├── AdminLogin.vue       # Admin password exchange form
│   ├── AppToaster.vue       # Persistent aria-live="polite" toast container
│   ├── CopyLinks.vue        # Escaped URL/HTML/Markdown/BBCode link rows
│   ├── BrandTitle.vue
│   ├── CollectionDialog.vue
│   ├── ConfirmActionDialog.vue
│   └── WelcomeView.vue      # Landing view with dynamic gsap import (skipped on reduced-motion)
├── composables/
│   ├── useCopy.ts           # Unified legacy-capable clipboard helper with toast feedback
│   ├── useToast.ts          # Global toast queue
│   └── usePhotoSwipe.ts     # Visual-order PhotoSwipe integration, caption UI element, preload: [0, 1]
└── utils/                   # Pure logic modules with co-located `*.test.ts` suites

functions/
├── env.d.ts                 # Cloudflare Workers CacheStorage.default & RequestInit.cf ambient types
├── worker.js                # Cloudflare Worker entrypoint routing `/api/*` and `/i/*` (`runWorkerFirst`)
├── i/[id].js                # `/i/:id` handler + public-only escaped OpenGraph/Twitter Card injection
├── _shared/
│   ├── access.js            # Visibility normalization, canReadImage, share token hashing/verification
│   ├── auth.js              # Rate-limited login, HMAC token signing (`ADMIN_TOKEN_SECRET` fallback `ADMIN_PASSWORD`)
│   ├── cache.js             # Canonical query-less `imageCacheKey` and `purgeImageCaches` (raw/thumb/large)
│   ├── http.js              # Shared `jsonResponse`, RFC 5987 `contentDispositionInline`, `mediaHeaders`
│   ├── image-projection.js  # Single source of truth `projectImage`, `isImageIndex`, JSDoc `ProjectedImage`
│   ├── log.js               # Single-line JSON structured logger with redaction and truncation
│   ├── meta-index.js        # `withIndexLock`, index read/write/stamp, rebuild, collection visibility heal, drift
│   └── tags.js              # Workers AI tagging with chunked Base64 encoding and truncated logs
└── api/
    ├── auth.js              # POST/GET/DELETE `/api/auth`
    ├── collections.js       # GET/POST/PATCH/DELETE `/api/collections` (intent-first cascade + lock merge)
    ├── health.js            # Admin-only read-only health check (non-admin 404)
    ├── images/index.js      # GET `/api/images` (+ admin `?verify=1`), POST upload (Content-Length 413 guard)
    ├── images/[id].js       # GET/PATCH/DELETE `/api/images/:id` (lock re-read + share propagation)
    ├── raw/[id].js          # Original media delivery
    ├── large/[id].js        # 1600px deterministic WebP variant for public JPEG/PNG/AVIF (raw fallback)
    ├── thumb/[id].js        # Stored WebP/JPEG thumbnail or deterministic WebP resize fallback
    └── tags/backfill.js     # Conditional tags-only backfill with 2MB fallback original cap

scripts/
├── rebuild-r2-index.mjs     # CLI & importable R2 index rebuild (retry, abort on error, heal visibility, write stamp)
├── self-check.js            # Static invariants + handler smoke checks
├── smoke-live.mjs           # Read-only production smoke test
└── generate-image-variants.py

cloudflare.config.ts         # Cloudflare Workers + Static Assets config (`runWorkerFirst`, SPA `notFoundHandling`, R2/AI bindings)
```

---

## Module Boundaries

- **Pure logic in `src/utils/`**: Keep validation, pagination, token shape checks, link escaping, and thumbnail LRU reconciliation free of Vue/DOM coupling so `node --test` runs them directly.
- **Shared Workers helpers in `functions/_shared/`**: Handlers compose `http.js`, `access.js`, `auth.js`, `cache.js`, `image-projection.js`, `meta-index.js`, and `log.js` instead of duplicating response headers, locking, or ACL checks.
- **Shared copy path**: All clipboard actions route through `src/composables/useCopy.ts` (except `usePhotoSwipe.ts`, which uses `useClipboard({ legacy: true })` directly to satisfy the self-check invariant).
- **Co-located tests**: Place backend tests alongside handlers/helpers as `*.test.js` and frontend pure-logic tests alongside utilities as `*.test.ts`.
