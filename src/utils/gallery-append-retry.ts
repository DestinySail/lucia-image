/**
 * FE-9：追加（append）分页失败时的退避状态机。
 *
 * 之前 append 失败被完全吞掉、`hasMore` 保持 true，滚到底部会静默地反复重试同一个坏请求。
 * 现在：连续失败按指数退避推迟下一次自动追加，达到上限后暂停自动追加（等一次成功的整页加载再来）。
 */

export interface AppendRetryState {
  /** 连续失败次数（成功后归零）。 */
  failures: number;
  /** 允许下一次 append 的时间戳（ms）；0 表示无退避。 */
  retryAt: number;
  /** 连续失败达到上限，暂停自动追加。 */
  exhausted: boolean;
}

/** 第 1/2/3 次连续失败后的等待时间；长度同时是"连续失败多少次后暂停"的上限。 */
export const APPEND_RETRY_DELAYS_MS = [2000, 5000, 12000];
export const APPEND_FAILURE_LIMIT = APPEND_RETRY_DELAYS_MS.length;

export function idleAppendRetry(): AppendRetryState {
  return { failures: 0, retryAt: 0, exhausted: false };
}

/** 某个连续失败次数对应的等待毫秒数。 */
export function appendRetryDelayMs(failures: number) {
  const index = Math.min(Math.max(failures, 1), APPEND_RETRY_DELAYS_MS.length) - 1;
  return APPEND_RETRY_DELAYS_MS[index];
}

/** 记一次失败：推进退避窗口，达到上限时置 exhausted。 */
export function registerAppendFailure(state: AppendRetryState, now: number): AppendRetryState {
  const failures = state.failures + 1;
  return {
    failures,
    retryAt: now + appendRetryDelayMs(failures),
    exhausted: failures >= APPEND_FAILURE_LIMIT,
  };
}

/** 成功拿到一页数据后恢复自动追加。 */
export function resetAppendRetry(): AppendRetryState {
  return idleAppendRetry();
}

/** 现在是否允许发起 append 请求。 */
export function canAttemptAppend(state: AppendRetryState, now: number) {
  return !state.exhausted && now >= state.retryAt;
}

/** 失败后给用户看的中文提示（纯函数，便于测试）。 */
export function appendFailureMessage(state: AppendRetryState) {
  if (state.exhausted) {
    return "加载更多连续失败，已暂停自动加载；点刷新可重试。";
  }
  return `加载更多失败，${Math.round(appendRetryDelayMs(state.failures) / 1000)} 秒后自动重试。`;
}
