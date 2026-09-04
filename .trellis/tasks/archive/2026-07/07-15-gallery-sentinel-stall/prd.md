# 修复已相交分页哨兵不再触发

## Goal

修复 sentinel 初始已进入预加载区时，后续向下滚动仍不发起分页请求的线上回归。

## Requirements

- 当 sentinel 在观察器安装时已经相交，后续首次向下滚动仍必须触发一页加载。
- observer 回调和滚动回调必须共享同一份相交状态，不能依赖 IntersectionObserver 再次通知。
- 每次分页开始时消费掉当前向下意图，布局完成后不得因 observer 重新安装自动串联下一页。
- 保留现有方向、加载中、hasMore 守卫及 Masonry 滚动位置恢复。
- 不新增依赖，使用现有 Node 测试与真实浏览器验证。

## Acceptance Criteria

- [x] 回归测试覆盖“先相交、后向下滚动”的事件顺序，并先红后绿。
- [x] sentinel 已相交时，向下滚动产生且只产生一个 cursor 请求。
- [x] 布局完成并重装 observer 后，不会自动连续请求下一页。
- [x] 回到顶部不产生分页请求，追加前后 scrollTop 不跳动。
- [x] `pnpm check`、`pnpm build`、`git diff --check` 通过。

## Notes

- 修复已通过 `1bc5836` 部署到 Cloudflare；用户继续进行图库滚动条和详情体验调整。
