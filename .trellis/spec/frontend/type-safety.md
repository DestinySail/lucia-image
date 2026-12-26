# Type Safety

> Dual static type gates covering both the Vue/TypeScript frontend and the plain-JavaScript Cloudflare Workers backend.

---

## Dual Gates

1. **Frontend**: `vue-tsc --noEmit` (`tsconfig.json`, `strict: true`, covers `src/**/*.ts`, `src/**/*.vue`, `vite.config.ts`).
2. **Backend**: `tsc -p tsconfig.functions.json` (`allowJs: true`, `checkJs: true`, covers `functions/**/*.js` + `functions/env.d.ts`, excluding `*.test.js`).

Both commands run inside `pnpm check` and CI (`.github/workflows/ci.yml`).

---

## Single Source of Truth

- `functions/_shared/image-projection.js` defines the JSDoc `@typedef` for `ImageVisibility` and `ProjectedImage`, and annotates `projectImage(meta)` with `@returns {ProjectedImage}`.
- `src/types.ts` imports `type { ProjectedImage }` and runs compile-time assignability and key-coverage checks against `ImageItem`. Field drift between backend projection and frontend types fails `vue-tsc --noEmit`.
- Dead placeholder fields (`color`, `ratio`, `demo`) are removed rather than carried as optional properties.

---

## Runtime Validation at Trust Boundaries

Static types vanish at runtime. Enforce bounds inside handlers and parsers:

- **Upload API (`functions/api/images/index.js`)**: `Content-Length` pre-check (`413`), magic-byte signature verification, `normalizeDimension` (integers `1..65535` or `null`), `clientId` regex `/^[\w.:-]{1,128}$/`, `sanitizeFileName` (strip control chars, cap at 200 Unicode code points), and WebP/JPEG thumbnail MIME checks.
- **Image PATCH (`functions/api/images/[id].js`)**: `normalizeTags` (≤20 tags, ≤30 code points each), `normalizeIds` (≤100 IDs), `effectiveCollections` share/collection conflict checks (`409`), and rejection of bare `visibility: "unlisted"` without an existing token or `share: "rotate"` (`400`).
- **Headers & Output Escaping**:
  - `functions/_shared/http.js` encodes `Content-Disposition` with ASCII fallback + RFC 5987 UTF-8 `filename*`.
  - `functions/i/[id].js` HTML-escapes all injected OpenGraph fields and injects metadata only for `public` images.
  - `src/utils/links.ts` escapes HTML attributes and Markdown alt/URL syntax to block pasted XSS.
  - `src/composables/usePhotoSwipe.ts` writes lightbox captions solely via `textContent`.

---

## Ambient Workers Types

`functions/env.d.ts` extends `CacheStorage` (`default: Cache`) and `RequestInit` (`cf.image`, `cacheEverything`, `cacheTtl`) so `checkJs` verifies Cloudflare Workers handlers without pulling in heavy runtime packages.

---

## Forbidden Patterns

- Do not silence `checkJs` or `vue-tsc` failures by loosening `tsconfig.json` or adding blanket `@ts-ignore`.
- Do not hand-write a second image projection shape outside `functions/_shared/image-projection.js`.
- Do not interpolate unescaped filenames, tags, or URLs into HTML strings or Markdown links.
