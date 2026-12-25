import assert from "node:assert/strict";
import { test } from "node:test";
import { createLoadSequence } from "./load-sequence.ts";

test("a newer replace invalidates an older in-flight replace", () => {
  const sequence = createLoadSequence();
  const first = sequence.beginReplace();
  const second = sequence.beginReplace();

  assert.equal(sequence.isCurrent(first), false);
  assert.equal(sequence.isCurrent(second), true);
  assert.equal(sequence.finish(first), true);
  assert.equal(sequence.isCurrent(second), true);
  assert.equal(sequence.finish(second), false);
  assert.equal(sequence.isCurrent(second), false);
});

test("a newer replace invalidates an in-flight append from an older generation", () => {
  const sequence = createLoadSequence();
  const append = sequence.beginAppend();
  assert.equal(sequence.isCurrent(append), true);

  const replace = sequence.beginReplace();
  assert.equal(sequence.isCurrent(append), false);
  assert.equal(sequence.isCurrent(replace), true);

  assert.equal(sequence.finish(append), true);
  assert.equal(sequence.finish(replace), false);
});

test("consecutive appends in the same generation stay current together", () => {
  const sequence = createLoadSequence();
  const first = sequence.beginAppend();
  const second = sequence.beginAppend();

  assert.equal(sequence.isCurrent(first), true);
  assert.equal(sequence.isCurrent(second), true);
  assert.equal(sequence.finish(first), true);
  assert.equal(sequence.isCurrent(first), false);
  assert.equal(sequence.isCurrent(second), true);
  assert.equal(sequence.finish(second), false);
});

test("an append started during the current replace stays valid until another replace", () => {
  const sequence = createLoadSequence();
  const replace = sequence.beginReplace();
  const append = sequence.beginAppend();

  assert.equal(sequence.isCurrent(replace), true);
  assert.equal(sequence.isCurrent(append), true);
  assert.equal(sequence.finish(replace), true);
  assert.equal(sequence.finish(append), false);
});

test("a stale replace finishing after the active replace completed returns false", () => {
  const sequence = createLoadSequence();
  const first = sequence.beginReplace();
  const second = sequence.beginReplace();

  assert.equal(sequence.finish(second), false);
  assert.equal(sequence.finish(first), false);
});
