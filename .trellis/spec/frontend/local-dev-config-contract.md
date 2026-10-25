# Local Dev Config Contract

> Tracked config must be fork-safe. Author production bindings stay on the local machine only.

## Scenario: Open-source local config

### 1. Scope / Trigger

- Trigger: env wiring, Wrangler bindings, Vite dev proxy, deploy/smoke scripts, and one-shot R2 admin scripts.
- Applies when changing `wrangler.toml*`, `vite.config.ts`, `.env*`, `scripts/deploy.mjs`, `scripts/smoke-live.mjs`, or `scripts/rebuild-r2-index.mjs`.

### 2. Signatures

| Surface | Signature |
| --- | --- |
| Vite proxy env | `process.env.VITE_DEV_API_PROXY?: string` |
| Rebuild script CLI | `CF_API_TOKEN=… CF_ACCOUNT_ID=… CF_R2_BUCKET=… node scripts/rebuild-r2-index.mjs` |
| Deploy script | `pnpm deploy` → `node scripts/deploy.mjs` (assumes `dist/` is built; branch fixed to `main`) |
| Smoke script CLI | `SMOKE_BASE_URL=… node scripts/smoke-live.mjs [--include-auth]` (GET by default, exit code 1 on any failure) |
| Wrangler local file | `wrangler.toml` (gitignored), created from `wrangler.toml.example` |
| Pages secret | `ADMIN_PASSWORD` in Cloudflare dashboard / local `.dev.vars` |

### 3. Contracts

**Environment keys**

| Key | Required | Used by | Notes |
| --- | --- | --- | --- |
| `VITE_DEV_API_PROXY` | optional | `vite.config.ts` | If non-empty after trim, proxy `/api` to this origin; otherwise no proxy |
| `CF_PAGES_PROJECT` | optional | `scripts/deploy.mjs` | Pages project name; overrides `wrangler.toml` `name`, otherwise falls back to `lucia-image` |
| `SMOKE_BASE_URL` | optional | `scripts/smoke-live.mjs` | Base URL for the read-only smoke test; defaults to the production domain |
| `CF_API_TOKEN` | required for rebuild | `scripts/rebuild-r2-index.mjs` | Cloudflare API token with R2 read/write |
| `CF_ACCOUNT_ID` | required for rebuild | same | Never hardcode in tracked files |
| `CF_R2_BUCKET` | required for rebuild | same | Never hardcode production bucket in tracked files |
| `ADMIN_PASSWORD` | required for admin APIs | Pages env / `.dev.vars` | Never commit |

**Tracked vs local files**

| File | Tracked | Purpose |
| --- | --- | --- |
| `wrangler.toml.example` | yes | Placeholder bucket, `remote` commented off |
| `wrangler.toml` | no (gitignore) | Author/contributor real bindings |
| `.env.example` | yes | Documents optional `VITE_DEV_API_PROXY` |
| `.env` / `.env.*` | no | Local overrides |
| `.dev.vars` | no | Local Pages Functions secrets |

**self-check**

- Prefer `wrangler.toml` when present; otherwise read `wrangler.toml.example`.

### 4. Validation & Error Matrix

| Condition | Behavior |
| --- | --- |
| `VITE_DEV_API_PROXY` unset/blank | `pnpm dev` starts without `/api` proxy |
| `VITE_DEV_API_PROXY` set | `/api` → that origin with `changeOrigin: true` |
| rebuild missing any of `CF_*` | exit 1 + usage text listing required env vars |
| `CF_PAGES_PROJECT` unset | `scripts/deploy.mjs` falls back to `wrangler.toml` `name`, then `lucia-image`, and logs which source it used |
| `SMOKE_BASE_URL` unset | smoke test targets the production domain |
| smoke check fails | exit code 1 (usable as a gate); `--include-auth` adds one wrong-password POST that writes an `auth-rate/` record |
| tracked file hardcodes Account ID / oauth path scrape | forbidden |
| `remote = true` against another party's production resources | forbidden operational practice (document warning) |

### 5. Good / Base / Bad Cases

- **Good**: contributor copies `wrangler.toml.example` → own bucket; leaves `remote` off; sets own `.dev.vars`.
- **Base**: author keeps local gitignored `wrangler.toml`; optional `.env.local` with `VITE_DEV_API_PROXY` for production API during Vite HMR.
- **Bad**: committing `wrangler.toml` with real bucket + `remote = true`, or hardcoding Account ID in scripts.

### 6. Tests Required

- `scripts/self-check.js` succeeds with local `wrangler.toml` and with only `wrangler.toml.example`.
- Workspace search must not find hardcoded Cloudflare Account IDs in tracked sources.
- Rebuild script without env vars exits non-zero.

### 7. Wrong vs Correct

#### Wrong

```js
const account = "9785…hardcoded…";
const target = "https://your-project.pages.dev"; // always proxy production
```

#### Correct

```js
const account = process.env.CF_ACCOUNT_ID?.trim();
const apiProxyTarget = process.env.VITE_DEV_API_PROXY?.trim();
// proxy only when apiProxyTarget is set
```
