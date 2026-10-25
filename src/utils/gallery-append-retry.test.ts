import assert from "node:assert/strict";
import { test } from "node:test";
import {
  APPEND_FAILURE_LIMIT,
  APPEND_RETRY_DELAYS_MS,
  appendFailureMessage,
  appendRetryDelayMs,
  canAttemptAppend,
  idleAppendRetry,
  registerAppendFailure,
  resetAppendRetry,
} from "./gallery-append-retry.ts";

test("a fresh append retry state allows the first request", () => {
  assert.equal(canAttemptAppend(idleAppendRetry(), 0), true);
});

test("the first append failure waits before the next automatic retry", () => {
  const now = 1_000;
  const state = registerAppendFailure(idleAppendRetry(), now);

  assert.equal(canAttemptAppend(state, now), false);
  assert.equal(canAttemptAppend(state, now + APPEND_RETRY_DELAYS_MS[0] - 1), false);
  assert.equal(canAttemptAppend(state, now + APPEND_RETRY_DELAYS_MS[0]), true);
});

test("consecutive append failures back off exponentially", () => {
  assert.deepEqual(APPEND_RETRY_DELAYS_MS, [2000, 5000, 12000]);
  assert.equal(appendRetryDelayMs(1), 2000);
  assert.equal(appendRetryDelayMs(2), 5000);
  assert.equal(appendRetryDelayMs(3), 12000);
  // 超出上限的次数沿用最后一档，不会无限增长
  assert.equal(appendRetryDelayMs(9), APPEND_RETRY_DELAYS_MS[APPEND_RETRY_DELAYS_MS.length - 1]);
});

test("append failures stop being retried automatically once the limit is hit", () => {
  let state = idleAppendRetry();
  let now = 0;
  for (let attempt = 0; attempt < APPEND_FAILURE_LIMIT; attempt += 1) {
    state = registerAppendFailure(state, now);
    now += appendRetryDelayMs(state.failures);
  }

  assert.equal(state.failures, APPEND_FAILURE_LIMIT);
  assert.equal(state.exhausted, true);
  // 即使退避窗口早已过去，也不该再自动追加（避免反复撞同一个失败请求）
  assert.equal(canAttemptAppend(state, now + 60_000), false);
});

test("a successful page load clears the append backoff", () => {
  const failed = registerAppendFailure(registerAppendFailure(idleAppendRetry(), 0), 3000);

  const reset = resetAppendRetry();

  assert.deepEqual(reset, idleAppendRetry());
  assert.equal(canAttemptAppend(reset, 3000), true);
  assert.equal(failed.failures, 2);
});

test("append failure messages are chinese and explain the wait or the pause", () => {
  const first = registerAppendFailure(idleAppendRetry(), 0);
  assert.equal(appendFailureMessage(first), "加载更多失败，2 秒后自动重试。");

  let exhausted = idleAppendRetry();
  for (let attempt = 0; attempt < APPEND_FAILURE_LIMIT; attempt += 1) {
    exhausted = registerAppendFailure(exhausted, 0);
  }
  assert.match(appendFailureMessage(exhausted), /已暂停自动加载/);
});
