import assert from "node:assert/strict";
import { test } from "node:test";
import { backfillSummaryMessage, shouldContinueBackfill } from "./tag-backfill.ts";

test("a batch that only skipped images still counts as progress", () => {
  // B-1 之后：整页都因管理员并发改 ACL 被跳过 → updated 为 0，但游标真的推进了
  assert.equal(shouldContinueBackfill({ updated: 0, skipped: 3, remaining: true }), true);
  assert.equal(shouldContinueBackfill({ updated: 2, skipped: 0, remaining: true }), true);
});

test("a batch with no progress or no remaining work stops the loop", () => {
  assert.equal(shouldContinueBackfill({ updated: 0, skipped: 0, remaining: true }), false);
  assert.equal(shouldContinueBackfill({ updated: 5, skipped: 0, remaining: false }), false);
  assert.equal(shouldContinueBackfill({ updated: 0, skipped: 3, remaining: false }), false);
});

test("the backfill summary keeps the existing wording when nothing was skipped", () => {
  assert.equal(backfillSummaryMessage(3, 0, 0), "已补 3 张旧图片标签。");
  assert.equal(backfillSummaryMessage(1, 0, 2), "已补 1 张，2 张失败。");
});

test("the backfill summary explains skipped images", () => {
  assert.equal(backfillSummaryMessage(2, 1, 0), "已补 2 张，1 张已跳过。");
  assert.match(backfillSummaryMessage(0, 4, 0), /4 张已跳过/);
  assert.match(backfillSummaryMessage(0, 4, 0), /没有需要补标签/);
});
