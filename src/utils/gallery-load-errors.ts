import { resetAppendRetry } from "./gallery-append-retry.ts";
import type { AppendRetryState } from "./gallery-append-retry.ts";

/**
 * B-15 新契约：`GET /api/images?cursor=` 指向已删除 / 已被过滤掉的图时，后端返回
 * `400 { error: "Invalid cursor" }`，不再静默回落到第 1 页。
 *
 * 对前端来说这不是网络故障，而是"列表快照已经过期"：已加载的 N 页内容仍然有效，
 * 因此**不要**自动重载第 1 页（会替换掉已加载内容并把滚动位置拽回顶部），
 * 只需标记列表过期、暂停追加、清掉 append 退避，并告诉用户去刷新。
 */
export const INVALID_CURSOR_ERROR = "Invalid cursor";
export const INVALID_CURSOR_MESSAGE = "列表内容已变化，请下拉或点刷新重新加载。";

export function isInvalidCursorFailure(status: number, error: unknown): boolean {
  return status === 400 && error === INVALID_CURSOR_ERROR;
}

export interface GalleryInvalidCursorRecovery {
  listStale: boolean;
  hasMoreImages: boolean;
  appendRetry: AppendRetryState;
  message: string;
}

/** 过期 cursor 的恢复动作（纯值，方便测试与复用）。 */
export function invalidCursorRecovery(): GalleryInvalidCursorRecovery {
  return {
    listStale: true,
    hasMoreImages: false,
    // 不是网络故障：不进退避窗口，用户刷新后可以立刻重新分页。
    appendRetry: resetAppendRetry(),
    message: INVALID_CURSOR_MESSAGE,
  };
}
