# Local Dev Config Contract

> Tracked config must be fork-safe. Author production bindings stay on the local machine only.

## Scenario: Open-source local config

### 1. Scope / Trigger

- Trigger: env wiring, `cloudflare.config.ts` bindings, `cf` CLI dev/build/deploy scripts, Vite dev proxy, smoke scripts, and one-shot R2 admin scripts.
- Applies when changing `cloudflare.config.ts`, `vite.config.ts`, `.env*`, `.dev.vars`, `scripts/smoke-live.mjs`, or `scripts/rebuild-r2-index.mjs`.

### 2. Signatures

| Surface | Signature |
| --- | --- |
| Local dev server | `pnpm dev` → `cf dev` (`@cloudflare/vite-plugin`, serves Vue HMR, Static Assets, and local `functions/worker.js`) |
| Build command | `pnpm build` → `vue-tsc --noEmit && cf build` |
| Deploy command | `pnpm deploy` → `vue-tsc --noEmit && cf deploy` |
| Vite proxy env | `process.env.VITE_DEV_API_PROXY?: string` |
| Rebuild script CLI | `CF_API_TOKEN=… CF_ACCOUNT_ID=… CF_R2_BUCKET=… node scripts/rebuild-r2-index.mjs` |
| Smoke script CLI | `SMOKE_BASE_URL=… node scripts/smoke-live.mjs [--include-auth]` (GET by default, exit code 1 on any failure) |
| Cloudflare config | `cloudflare.config.ts` (tracked), reads `CF_WORKER_NAME`, `CF_R2_BUCKET`, and optional `CF_CUSTOM_DOMAIN` from local `.env` |
| Worker secret | `ADMIN_PASSWORD` in Cloudflare Worker secrets / local `.dev.vars` |

### 3. Contracts

**Environment keys**

| Key | Required | Used by | Notes |
| --- | --- | --- | --- |
| `CF_WORKER_NAME` | optional | `cloudflare.config.ts` | Worker script name; defaults to `lucia-image` |
| `CF_R2_BUCKET` | required for deploy & rebuild | `cloudflare.config.ts`, `scripts/rebuild-r2-index.mjs` | R2 bucket bound to `IMAGE_BUCKET`; never hardcode production bucket in tracked files |
| `CF_CUSTOM_DOMAIN` | optional | `cloudflare.config.ts` | Custom domain route for the deployed Worker |
| `VITE_DEV_API_PROXY` | optional | `vite.config.ts` | If non-empty after trim, proxy `/api` to this origin; otherwise local Worker handles `/api` |
| `SMOKE_BASE_URL` | optional | `scripts/smoke-live.mjs` | Base URL for the read-only smoke test; defaults to the production domain |
| `CF_API_TOKEN` | required for rebuild | `scripts/rebuild-r2-index.mjs` | Cloudflare API token with R2 read/write |
| `CF_ACCOUNT_ID` | required for rebuild | same | Never hardcode in tracked files |
| `ADMIN_PASSWORD` | required for admin APIs | Worker secrets / `.dev.vars` | Never commit |

**Tracked vs local files**

| File | Tracked | Purpose |
| --- | --- | --- |
| `cloudflare.config.ts` | yes | Workers + Static Assets config (`functions/worker.js`, `assets.notFoundHandling = "single-page-application"`, `assets.runWorkerFirst` for `/api/*` and `/i/*`, `IMAGE_BUCKET`, `AI`) |
| `.env.example` | yes | Placeholder `CF_WORKER_NAME`, `CF_R2_BUCKET`, commented `CF_CUSTOM_DOMAIN` |
| `.env` / `.env.*` | no (gitignore) | Local overrides (`CF_*`, optional `VITE_DEV_API_PROXY`) |
| `.dev.vars` | no (gitignore) | Local Worker secrets (`ADMIN_PASSWORD`, optional `ADMIN_TOKEN_VERSION`) |

**self-check**

- Validates `cloudflare.config.ts` and `functions/worker.js` invariants without requiring any local `.env` or `.dev.vars` secrets.

### 4. Validation & Error Matrix

| Condition | Behavior |
| --- | --- |
| `VITE_DEV_API_PROXY` unset/blank | `pnpm dev` runs without `/api` proxy (local Worker serves `/api/*`) |
| `VITE_DEV_API_PROXY` set | `/api` → that origin with `changeOrigin: true` |
| rebuild missing any of `CF_*` | exit 1 + usage text listing required env vars |
| `SMOKE_BASE_URL` unset | smoke test targets the production domain |
| smoke check fails | exit code 1 (usable as a gate); `--include-auth` adds one wrong-password POST that writes an `auth-rate/` record |
| tracked file hardcodes Account ID / production bucket / oauth path scrape | forbidden |
| pointing local config at another party's production resources | forbidden operational practice (document warning) |

### 5. Good / Base / Bad Cases

- **Good**: contributor copies `.env.example` → `.env` with own `CF_WORKER_NAME` and `CF_R2_BUCKET`, sets own `.dev.vars`, and runs `pnpm dev`.
- **Base**: author keeps local gitignored `.env` and `.dev.vars`; optional `.env.local` with `VITE_DEV_API_PROXY` when targeting a deployed API during Vite HMR.
- **Bad**: committing `.env` / `.dev.vars`, hardcoding a real production bucket in `cloudflare.config.ts`, or hardcoding Account ID in scripts.

### 6. Tests Required

- `scripts/self-check.js` succeeds in a clean checkout with only tracked files (`.env.example` and `cloudflare.config.ts`).
- Workspace search must not find hardcoded Cloudflare Account IDs in tracked sources.
- Rebuild script without env vars exits non-zero.

### 7. Wrong vs Correct

#### Wrong

```js
const account = "9785…hardcoded…";
const target = "https://your-worker.workers.dev"; // always proxy production
```

#### Correct

```js
const account = process.env.CF_ACCOUNT_ID?.trim();
const apiProxyTarget = process.env.VITE_DEV_API_PROXY?.trim();
// proxy only when apiProxyTarget is set
```
