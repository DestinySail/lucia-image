import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_TAGS,
  MAX_TAG_LENGTH,
  normalizeTags,
  parseTagInput,
  splitTagInput,
  validateTags,
} from "./tag-validation.ts";

test("tag input splits on half-width comma, full-width comma, and newlines", () => {
  assert.deepEqual(splitTagInput("秋天,人像，夜景\n街拍"), ["秋天", "人像", "夜景", "街拍"]);
});

test("tag normalization trims and dedupes case-insensitively like the pages function", () => {
  assert.deepEqual(normalizeTags([" 新标签 ", "新标签", "", "  "]), ["新标签"]);
  assert.deepEqual(normalizeTags(["Portrait", "portrait", " PORTRAIT "]), ["Portrait"]);
});

test("tag validation accepts 20 tags of 30 characters", () => {
  const tags = Array.from({ length: MAX_TAGS }, (_, index) => `${index}`.padEnd(MAX_TAG_LENGTH, "字"));
  const result = validateTags(tags);

  assert.equal(result.ok, true);
  assert.deepEqual(result.ok && result.tags, tags);
});

test("tag validation rejects a 21st tag with a chinese message", () => {
  const result = validateTags(Array.from({ length: MAX_TAGS + 1 }, (_, index) => `标签${index}`));

  assert.equal(result.ok, false);
  assert.match(result.ok ? "" : result.error, /最多 20 个/);
});

test("tag validation rejects a 31-character tag before the server does", () => {
  const result = validateTags(["正常标签", "长".repeat(MAX_TAG_LENGTH + 1)]);

  assert.equal(result.ok, false);
  assert.match(result.ok ? "" : result.error, /最多 30 个字符/);
});

test("tag validation counts code points instead of utf-16 code units", () => {
  // 31 个 emoji = 62 个 UTF-16 code unit，但按字符（code point）算应判超限
  assert.equal(validateTags(["🙂".repeat(MAX_TAG_LENGTH)]).ok, true);
  assert.equal(validateTags(["🙂".repeat(MAX_TAG_LENGTH + 1)]).ok, false);
});

test("parseTagInput validates the editor value end to end", () => {
  assert.deepEqual(parseTagInput(" 夜景, 夜景 ，街拍 "), { ok: true, tags: ["夜景", "街拍"] });
  assert.equal(parseTagInput("").ok, true);
  assert.equal(parseTagInput(Array.from({ length: 21 }, (_, index) => `t${index}`).join(",")).ok, false);
});
