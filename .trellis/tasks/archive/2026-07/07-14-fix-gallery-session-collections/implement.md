# Implementation

1. Make collection selection an awaited store action and remove the duplicate page watcher.
2. Give `loadImages` distinct messages for empty gallery, empty collection, failed request, and unauthorized session.
3. Remove isolate-local aggregate-index caching while retaining the R2 aggregate index.
4. Remove the admin Cookie, persist only the signed token in `sessionStorage`, restore it before app mount, and preserve anonymous `/admin` login behavior without persisting the password.
5. Localize visibility icon titles and accessible labels.
6. Render tokenized `/i/:id` routes through the existing single-image detail component and skip the gallery list request entirely.
7. Replace browser deletion confirmations and collection name prompts with reusable state inside the installed shadcn-vue Dialog primitives.
8. Add collection visibility to the existing collection index/API, reject conflicting memberships, and synchronize it sequentially to existing and newly added members.
9. Replace the ambiguous batch “完成” toggle with explicit save/cancel behavior; reload the active collection after successful writes.
10. Add local pending/error states to every changed asynchronous dialog/action, disable duplicate submissions, and preserve form state on failure.
11. Add the smallest self-check covering source contracts, collection visibility, cancel/no-write behavior, loading guards, isolated share loading, and cross-isolate fresh index reads.
12. Run `pnpm check`, `pnpm build`, and `git diff --check`; review the full diff.
13. Commit after user confirmation, archive the task, push, deploy with `pnpm deploy`, then verify the production UI in a real browser.
