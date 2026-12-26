# Quality Guidelines

> Quality gates and engineering contracts. Every clause maps to a runnable command or a greppable fact in this repository — not to an aspiration.

---

## Overview

**Gate = `pnpm check` + `pnpm build`. Both must be green.**

| Command | Actual contents | Covers |
| --- | --- | --- |
| `pnpm check` | `pnpm test` → `vue-tsc --noEmit` → `tsc -p tsconfig.functions.json` → `node scripts/self-check.js` | Behaviour tests + frontend types + backend `checkJs` types + static assertions |
| `pnpm build` | `vue-tsc --noEmit && cf build` | Types + real Workers and Static Assets bundle (chunk boundaries and Rolldown config errors only surface here) |

CI (`.github/workflows/ci.yml`) runs both on `push main`, every pull request, and manual dispatch: `pnpm install --frozen-lockfile` → `pnpm check` → `pnpm build`, on Node 24 (`node --test` runs `.ts` suites directly, which needs built-in type stripping; keep it in sync with `engines.node >= 22.18`).

`build` is a separate hard gate rather than part of `check` because `vue-tsc` never covers `functions/`, and a green `check` has historically hidden real regressions.

---

## Forbidden Patterns

1. **Committing `dist/`, `.env*` (except `.env.example`), `.dev.vars`, or `scripts/asset-originals/`.** All of them are in `.gitignore`. The originals directory matters most: the 4K files are the *input* for regenerating variants, not shipping material.
2. **Using `output.manualChunks` for code splitting.** Under Vite 8 / Rolldown the object form is unsupported, and the function form sucks `@vue/runtime-core` into `reka-ui` (measured: that chunk grows 32KB → 142KB and the entry is forced to preload it). Use `build.rollupOptions.output.codeSplitting.groups` with `priority`.
3. **`@import`-ing webfonts from CSS.** It creates a CSS → CSS → font blocking chain. Fonts belong in `index.html`: two `preconnect` links plus two `<link rel="stylesheet">` tags.
4. **Storing the token or password in `localStorage`.** See `image-access-contract.md`: only `sessionStorage["lucia_admin_token"]`.
5. **Background writers that "read an old snapshot → overwrite the whole meta object".** `backfill` writes `tags` only, re-reading the latest meta and comparing `visibility` / `collectionIds` / `hidden` first; on mismatch it skips the image and logs.
6. **Putting request URLs, request headers, passwords, admin tokens, share tokens, or full model output into logs.** Model output is recorded as `length` plus the first 200 characters only.
7. **Diagnostic endpoints that recompute or rebuild what they are diagnosing.** `GET /api/health` and `GET /api/images?verify=1` are read-only; the drift definition may only come from `inspectIndexDrift` in `_shared/meta-index.js` (one definition, two consumers).
8. **Bare `console.*` for event logs.** `functions/` currently has zero (tests intercepting `console.warn` excepted); events must be filterable by `event` in `cf observability tail`.
9. **Marking hash-less root static files `immutable`.** `/*.avif`, `/*.webp`, `/bg.jpg`, `/bg-mobile.jpg`, `/starfield-bg.jpg` get `max-age=604800` only — otherwise a returning visitor keeps the old copy after an image swap.

---

## Required Patterns

1. **New behaviour ships with a test that goes red when the behaviour breaks.** Current baseline: mutation sampling **10/10** (ten deliberate breakages, every one caught by the gate). A passing test alone is not evidence.
2. **`functions/` is checked by `tsc -p tsconfig.functions.json` (`checkJs`) plus `functions/**/*.test.js`.** Ambient Workers types live in `functions/env.d.ts`, and `src/types.ts` checks `ImageItem` against `ProjectedImage` at compile time. `scripts/self-check.js` covers static invariants and a small set of handler smoke checks.
3. **Tests live next to the code they cover.** Backend: `functions/_shared/*.test.js` and `functions/api/**/*.test.js` (17 files). Frontend pure logic: `src/utils/*.test.ts` (7 files). `pnpm test` runs both sets.
4. **All logging goes through `functions/_shared/log.js`**: `log(level, event, fields, env)` / `logInfo` / `logWarn` / `logError`. One JSON line, fixed `level`/`event`/`ts`, a `requestId` (from `cf-ray`) on request-path events, never throws, field names redacted.
5. **Static assets are cached by "has a content hash or not".** `/assets/*` (Vite output, hashed) → `immutable`; root images (not hashed) → `max-age=604800`, with rename-or-purge when the bytes change.
6. **Run `pnpm check` after every change.** Add `pnpm build` whenever `cloudflare.config.ts`, `vite.config.ts`, dependencies, `index.html`, or `public/_headers` change.

---

## Observability contract

The full event table (34 events, each with trigger and key fields) lives in `README.md` §可观测. The non-negotiable boundaries:

- **Event names** are snake_case with a domain prefix: `auth_*` / `upload_*` / `tag_*` / `index_*` / `share_*` / `purge` / `collection_*` / `backfill_*` / `health_*`.
- **Redaction**: callers never pass passwords, admin tokens, or share tokens; `REDACTED_KEYS` matches `password` / `token` / `authorization` / `cookie` / `share` / `secret` / `signature` / `apikey` (case-insensitive) and replaces the value with `[redacted]`.
- **Limits**: strings truncate at 300 characters, arrays at 20 items, objects at 40 keys, nesting at depth 3; `Error` becomes `{ name, message }`; circular references become `[circular]`.
- **Logging must never break a request**: `log()` swallows every failure internally.
- **Health check**: `GET /api/health` returns `ok` / `indexCount` / `metaCount` / `drift{missing,extra}` / `stamp` / `tagsMissing` / `checkedAt`; non-admins get `404` (not 401); `tagsMissing` is `null` when the index is absent instead of a fake `0`.
- **Optional Analytics Engine**: data points are written only when an `ANALYTICS` binding exists; otherwise the write is skipped silently and no deployment configuration is required.

---

## Testing Requirements

- Every behaviour change in a handler or pure function gets at least one assertion, and that assertion must fail when the implementation is broken. Do not settle for a success-path-only test.
- Backend tests reuse the in-memory R2 double (see `functions/_shared/*.test.js`); never hit the real network or a real R2 bucket.
- No extra test frameworks: extract frontend pure logic into `src/utils/` and test it with `node:test`. Component-level tests do not exist yet (**to be confirmed** whether vitest is worth adding).
- `node scripts/self-check.js` covers documentation wording, structure, and a few handler smoke checks only. It is never the sole defence for behaviour.

---

## Code Review Checklist

- [ ] `pnpm check` and `pnpm build` are both green (CI runs them too).
- [ ] New or changed behaviour has a test that goes red when it breaks.
- [ ] No `dist/`, `.env*` (except `.env.example`), `.dev.vars`, or `scripts/asset-originals/` in the diff.
- [ ] New events go through `log.js`; fields carry no URLs, headers, tokens, or full model output.
- [ ] Index writes are incremental patches or compensated (index deleted on failure); no read-old → write-whole.
- [ ] Cache changes distinguish hashed from hash-less assets.
- [ ] Docs (`README.md`, `CLAUDE.md`, `.trellis/spec`) match the implementation; anything uncertain is marked "to be confirmed" instead of guessed.
