# 开源前安全清理：配置脚本示例化

## Goal

在把仓库改为公开之前，去掉当前树中不该随源码传播的生产标识与硬编码耦合，并把本地/贡献者配置示例化，降低误连作者生产环境与暴露运维细节的风险。

## Background

- 远程：`DestinySail/lucia-image`；分支 `master`。
- 决策：**只改当前文件，不重写 Git 历史**；范围仅「配置 + 脚本 + 示例化」。
- 未发现已入库真实 `ADMIN_PASSWORD`、`.dev.vars`、Cloudflare OAuth/API Token。
- 已确认需处理的入库内容：
  - `scripts/rebuild-r2-index.mjs` 硬编码 Account ID / 生产 bucket，并读取本机 Wrangler oauth token 路径。
  - 入库 `wrangler.toml`：`bucket_name = "lumen-shelf"` 且 `remote = true`。
  - `vite.config.ts` 将 `/api` 代理写死为 `https://lucia-image.pages.dev`。
  - `scripts/self-check.js` 直接 `read("../wrangler.toml")`，改 wrangler 策略时必须同步。
  - README / CLAUDE.md 描述「代理线上 / remote R2」的作者工作流。

## Decisions

1. **Wrangler**：提交 `wrangler.toml.example`（`remote = false`、占位 bucket）；`wrangler.toml` 加入 `.gitignore` 并从 git 索引移除（本地文件保留给作者）。
2. **Vite dev 代理**：默认不代理；仅当设置 `VITE_DEV_API_PROXY` 时才代理到该 URL。
3. **运维脚本**：Account ID / bucket / token 全部来自环境变量，缺省时报错退出。
4. **文档**：README 保留演示站链接；明确 fork 后使用自有 Cloudflare 资源；说明本地覆盖文件与代理开关。
5. **历史**：不 filter-repo / 不 force-push；历史中旧 Account ID 可接受。

## Requirements

1. 当前工作区（排除 `.git`）不得再出现曾硬编码的 Cloudflare Account ID。
2. `scripts/rebuild-r2-index.mjs` 仅通过环境变量获取 `CF_ACCOUNT_ID`、`CF_R2_BUCKET`、`CF_API_TOKEN`（名称可在 design 定稿），缺省时给出可执行错误信息。
3. 仓库默认不包含可连接作者生产 R2 的 `wrangler.toml`；贡献者从 example 复制后自行填写。
4. `pnpm dev` 默认不把 `/api` 打到作者生产站；可选环境变量开启代理。
5. README 与必要的 CLAUDE.md 命令说明同步新工作流。
6. `.gitignore` 覆盖：`wrangler.toml`、`.dev.vars`、`.env` / `.env.*`（可保留 `.env.example`）、常见本地覆盖。
7. `pnpm check` 在「仅有 example、无本地 wrangler.toml」与「作者本地有 wrangler.toml」两种情况下都能通过（self-check 需兼容）。
8. 不删除 `.trellis/workspace` 个人日志；不改写 git 历史。

## Acceptance Criteria

- [ ] 工作区（排除 `.git`）无硬编码 Cloudflare Account ID 命中
- [ ] `git ls-files wrangler.toml` 为空；`wrangler.toml.example` 已跟踪且 `remote = false`
- [ ] 本地仍保留可用的 `wrangler.toml`（作者部署不中断）
- [ ] `vite.config.ts` 无硬编码 `lucia-image.pages.dev`；未设置 `VITE_DEV_API_PROXY` 时不配置 `/api` proxy
- [ ] rebuild 脚本无硬编码 account/bucket；无 token 时不读取固定本机路径作为唯一方案（token 也来自 env）
- [ ] README 说明：复制 example、`.dev.vars`、`VITE_DEV_API_PROXY`、勿 remote 连他人生产
- [ ] `.gitignore` 含 `wrangler.toml` 与 env 本地文件规则
- [ ] `pnpm check` 通过
- [ ] 无 history rewrite

## Out of Scope

- Git history rewrite / force push
- 删除 Trellis journal 或 agent 脚手架
- 修改 commit author 邮箱
- 线上轮换密码 / Cloudflare 登录态（仅可在 README 提示）
- 认证限流等安全加固代码改动
