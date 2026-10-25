import assert from "node:assert/strict";
import { test } from "node:test";
import { canAttemptAppend, idleAppendRetry } from "./gallery-append-retry.ts";
import {
  INVALID_CURSOR_ERROR,
  INVALID_CURSOR_MESSAGE,
  invalidCursorRecovery,
  isInvalidCursorFailure,
} from "./gallery-load-errors.ts";

test("only 400 Invalid cursor counts as an expired cursor", () => {
  assert.equal(isInvalidCursorFailure(400, INVALID_CURSOR_ERROR), true);
  assert.equal(isInvalidCursorFailure(400, "Invalid limit"), false);
  assert.equal(isInvalidCursorFailure(400, undefined), false);
  assert.equal(isInvalidCursorFailure(401, INVALID_CURSOR_ERROR), false);
  assert.equal(isInvalidCursorFailure(500, INVALID_CURSOR_ERROR), false);
});

test("an expired cursor refreshes the list instead of entering network backoff", () => {
  const recovery = invalidCursorRecovery();

  assert.equal(recovery.listStale, true);
  assert.equal(recovery.hasMoreImages, false);
  assert.deepEqual(recovery.appendRetry, idleAppendRetry());
  // 不是网络故障：刷新后应立即允许再次分页，不需要等退避窗口
  assert.equal(canAttemptAppend(recovery.appendRetry, 0), true);
});

test("the expired cursor message tells the user to refresh", () => {
  assert.equal(invalidCursorRecovery().message, INVALID_CURSOR_MESSAGE);
  assert.match(INVALID_CURSOR_MESSAGE, /刷新/);
});
