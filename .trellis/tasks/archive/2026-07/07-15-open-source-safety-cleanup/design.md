# Design: 开源前安全清理

## Approach

把「作者生产绑定」从**被跟踪的默认配置**挪到**本地未跟踪覆盖**；仓库只保留可 fork 的示例与显式开关。

## Boundaries

| 层 | 变更 |
|----|------|
| 运维脚本 | `scripts/rebuild-r2-index.mjs` 环境变量化 |
| Cloudflare 配置 | `wrangler.toml` 本地化；新增 `wrangler.toml.example` |
| 前端开发 | `vite.config.ts` 条件代理 |
| 文档 | `README.md`、必要的 `CLAUDE.md` 命令说明 |
| 忽略规则 | `.gitignore` |
| 自检 | `scripts/self-check.js` 兼容 example / 本地 wrangler |
| 示例 env | 新增 `.env.example`（可选代理变量说明） |

不改 `functions/` 鉴权逻辑、不改业务功能。

## Contracts

### 环境变量（rebuild 脚本）

| 变量 | 必填 | 含义 |
|------|------|------|
| `CF_API_TOKEN` | 是 | Cloudflare API Token（R2 读写权限） |
| `CF_ACCOUNT_ID` | 是 | Cloudflare Account ID |
| `CF_R2_BUCKET` | 是 | R2 bucket 名 |

缺任一变量：`process.exit(1)` + 中文/英文清晰提示如何设置。  
不再读取 `AppData/.../default.toml` 的 oauth_token（避免把「本机路径 + 自动抠 token」模式写进公开脚本）。

### Wrangler

**跟踪：`wrangler.toml.example`**

```toml
name = "lucia-image"
compatibility_date = "2026-07-02"
pages_build_output_dir = "dist"

[[r2_buckets]]
binding = "IMAGE_BUCKET"
bucket_name = "your-r2-bucket"
# preview_bucket_name 可选；默认不要 remote = true
# remote = true   # 仅当你明确要连 Cloudflare 远程 R2/AI 时再打开

[ai]
binding = "AI"
# remote = true
```

**本地未跟踪：`wrangler.toml`**  
作者现有文件保留（含真实 bucket 与 `remote = true` 若需要）。  
`git rm --cached wrangler.toml` 后由 `.gitignore` 忽略。

### Vite proxy

```ts
const apiProxyTarget = process.env.VITE_DEV_API_PROXY?.trim();
// server.proxy 仅在 apiProxyTarget 非空时设置 /api
```

`.env.example`：

```dotenv
# 可选：pnpm dev 时把 /api 代理到已部署实例或本地 Pages
# VITE_DEV_API_PROXY=http://127.0.0.1:8788
# VITE_DEV_API_PROXY=https://your-project.pages.dev
```

`.env` / `.env.local` / `.env.*.local` gitignore；`.env.example` 提交。

### self-check

- 读取顺序：`wrangler.toml` 若存在则用，否则 `wrangler.toml.example`。
- 断言保持「Pages 配置不含 ratelimits」等结构检查，不依赖生产 bucket 名或 `remote = true`。
- 若将来检查 vite：只断言「无硬编码 lucia-image.pages.dev」或「proxy 由 env 控制」（按最小改动，仅在现有断言受影响时改）。

## Compatibility

| 角色 | 行为 |
|------|------|
| 作者本机（保留现有 wrangler.toml） | `pnpm deploy` / `dev:pages` 与现在一致；`pnpm dev` 需在 `.env.local` 设 `VITE_DEV_API_PROXY` 才能继续代理生产 |
| 新 clone / fork | 复制 example → 填自己的 bucket；默认不 remote、不代理作者站 |
| CI / `pnpm check` | 无本地 wrangler 时读 example，仍通过 |

**作者迁移一步（实现后提醒，不自动写含 secret 的文件）：**

```powershell
# wrangler.toml 若已被 rm --cached，本地文件应仍在
# 若需要代理线上 API：
# 创建 .env.local → VITE_DEV_API_PROXY=https://lucia-image.pages.dev
```

## Trade-offs

- **默认不代理**：作者 `pnpm dev` 需多设一行 env；换取 fork 默认不打生产。
- **不提交 wrangler.toml**：真实 bucket 名不再出现在默认树；历史仍可能有（本次不清理）。
- **rebuild 强制 API Token**：比抠 oauth 略麻烦，但公开脚本更干净。

## Rollback

- 恢复跟踪 `wrangler.toml`、还原 vite 硬编码、还原脚本硬编码即可。
- 无数据迁移；纯配置/文档变更。
