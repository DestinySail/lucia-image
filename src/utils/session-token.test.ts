import assert from "node:assert/strict";
import { test } from "node:test";
import { hasUnexpiredTokenShape } from "./session-token.ts";

const NOW = 1_700_000_000_000;

test("accepts a well-formed unexpired token", () => {
  assert.equal(hasUnexpiredTokenShape(`${NOW + 60_000}.signature`, NOW), true);
  assert.equal(hasUnexpiredTokenShape(`${NOW + 1}.part1.part2`, NOW), true);
});

test("rejects expired or boundary timestamps", () => {
  assert.equal(hasUnexpiredTokenShape(`${NOW}.signature`, NOW), false);
  assert.equal(hasUnexpiredTokenShape(`${NOW - 1}.signature`, NOW), false);
});

test("rejects empty or non-string values", () => {
  assert.equal(hasUnexpiredTokenShape("", NOW), false);
  assert.equal(hasUnexpiredTokenShape(null as unknown as string, NOW), false);
  assert.equal(hasUnexpiredTokenShape(undefined as unknown as string, NOW), false);
});

test("rejects tokens missing separator or signature or timestamp", () => {
  assert.equal(hasUnexpiredTokenShape(`${NOW + 60_000}`, NOW), false);
  assert.equal(hasUnexpiredTokenShape(`${NOW + 60_000}.`, NOW), false);
  assert.equal(hasUnexpiredTokenShape(".signature", NOW), false);
});

test("rejects invalid numeric timestamps", () => {
  assert.equal(hasUnexpiredTokenShape("abc.signature", NOW), false);
  assert.equal(hasUnexpiredTokenShape("NaN.signature", NOW), false);
  assert.equal(hasUnexpiredTokenShape("Infinity.signature", NOW), false);
  assert.equal(hasUnexpiredTokenShape("-Infinity.signature", NOW), false);
});
