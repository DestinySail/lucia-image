# 修复私密图片预览与分享交互

## Goal

登录后所有图片统一使用 PhotoSwipe 查看原图，修复加载破图与工具栏复制，并让合集管理行固定在图片列表上方。

## Requirements

- 私密图片只能通过带管理员令牌的请求读取，再以临时对象 URL 交给 PhotoSwipe。
- 登录后点击私密、非公开或公开图片都使用 PhotoSwipe，不保留自定义私密详情弹窗。
- 图片鉴权请求完成前显示稳定的比例占位，不显示破图图标或文件名 alt 文本。
- 公开图片和带分享令牌的图片继续使用完整 PhotoSwipe 图集；私密图片按点击加载单张原图，避免批量下载私密原图。
- PhotoSwipe 复制动作必须有剪贴板降级；私密图片下载使用对象 URL，复制公开链接时给出明确不可用提示。
- 合集管理行放入现有 sticky 顶栏，图片列表只在其下方滚动，不改变无限加载的窗口滚动模型。
- 不新增依赖，不改变现有私密图片访问权限。

## Acceptance Criteria

- [ ] 登录后首页加载私密图片时不出现破图文件名，缩略图最终正常显示。
- [ ] 登录后点击私密和公开图片都只出现 PhotoSwipe。
- [ ] 私密 PhotoSwipe 显示鉴权后的原图，下载使用对象 URL，关闭后释放对象 URL。
- [ ] 公开或分享令牌图片仍可进入 PhotoSwipe，工具栏链接指向可公开读取的 URL。
- [ ] 合集管理行滚动时保持固定，图片列表从其下方滚动且无限加载正常。
- [ ] 自检、类型检查和生产构建通过，并在真实生产站完成视觉与交互验证。

## Notes

- Keep `prd.md` focused on requirements, constraints, and acceptance criteria.
- Lightweight tasks can remain PRD-only.
- For complex tasks, add `design.md` for technical design and `implement.md` for execution planning before `task.py start`.
