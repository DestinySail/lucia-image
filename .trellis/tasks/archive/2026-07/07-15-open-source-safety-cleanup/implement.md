# Implement: 开源前安全清理

## Checklist

1. **`.gitignore`**
   - 增加：`wrangler.toml`、`.env`、`.env.*`、保留例外 `!.env.example`
   - 确认已有：`.dev.vars`、`node_modules/`、`.wrangler/`、`dist/`

2. **`wrangler.toml.example`**
   - 从当前 `wrangler.toml` 派生：占位 `your-r2-bucket`，去掉 `remote = true`（或注释说明）
   - 保留 `name`、`compatibility_date`、`pages_build_output_dir`、R2 binding、AI binding

3. **停止跟踪 `wrangler.toml`**
   - `git rm --cached wrangler.toml`
   - 确认工作区文件仍在且内容未丢（作者生产配置）

4. **`scripts/rebuild-r2-index.mjs`**
   - 删除硬编码 account/bucket 与本机 oauth 路径读取
   - 读取 `CF_API_TOKEN`、`CF_ACCOUNT_ID`、`CF_R2_BUCKET`
   - 缺省报错；其余重建逻辑保持

5. **`vite.config.ts`**
   - 用 `process.env.VITE_DEV_API_PROXY` 条件设置 proxy
   - 移除硬编码 `https://lucia-image.pages.dev`

6. **`.env.example`**
   - 文档化可选 `VITE_DEV_API_PROXY`

7. **`scripts/self-check.js`**
   - wrangler 读取改为：存在 `wrangler.toml` 用它，否则 `wrangler.toml.example`
   - 若有依赖生产字符串的断言则放宽

8. **`README.md`**
   - 本地运行：复制 wrangler example、`.dev.vars`、可选 `.env.local` 代理
   - 警告：不要 `remote=true` 连他人 bucket；演示站仅供体验
   - 部署：使用自有 R2 / Pages 项目名 / `ADMIN_PASSWORD`

9. **`CLAUDE.md`（最小同步）**
   - `pnpm dev` 说明改为「默认不代理；可设 VITE_DEV_API_PROXY」
   - R2 bucket 表述改为绑定名 / 示例，避免把作者生产 bucket 写成唯一事实
   - 不借机大改无关段落

10. **验证**
    - 确认工作区（排除 `.git`）无硬编码 Cloudflare Account ID
    - `git ls-files wrangler.toml` 应为空
    - `pnpm check`
    - 确认本地 `wrangler.toml` 仍存在

## Validation Commands

```powershell
# 确认无硬编码 Cloudflare Account ID
git ls-files wrangler.toml
git check-ignore -v wrangler.toml
pnpm check
```

## Risky points

- `git rm --cached wrangler.toml`：勿误删工作区文件
- self-check 路径：贡献者无本地 wrangler 时必须走 example
- 作者后续 `pnpm dev` 需要 `.env.local` 才会代理线上（实现后口头提醒）

## Rollback

还原上述文件；`git add -f wrangler.toml` 可重新跟踪（若需要）。
