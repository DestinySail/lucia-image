import assert from "node:assert/strict";
import { test } from "node:test";
import { createCollectionAddPlan } from "./collection-membership.ts";

const collections = [
  { id: "private-a", visibility: "private" },
  { id: "private-b", visibility: "private" },
  { id: "public-a", visibility: "public" },
] as const;

test("collection add plan patches only images that are not already members", () => {
  const plan = createCollectionAddPlan([
    { id: "already", collectionIds: ["private-a"] },
    { id: "new", collectionIds: [] },
    { id: "same-visibility", collectionIds: ["private-b"] },
  ], collections[0], collections);

  assert.equal(plan.alreadyCount, 1);
  assert.equal(plan.conflictCount, 0);
  assert.deepEqual(plan.updates, [
    { id: "new", patch: { collectionIds: ["private-a"] } },
    { id: "same-visibility", patch: { collectionIds: ["private-b", "private-a"] } },
  ]);
});

test("collection add plan blocks the whole target when a membership visibility conflicts", () => {
  const plan = createCollectionAddPlan([
    { id: "conflict", collectionIds: ["public-a"] },
    { id: "otherwise-addable", collectionIds: [] },
  ], collections[0], collections);

  assert.equal(plan.alreadyCount, 0);
  assert.equal(plan.conflictCount, 1);
  assert.deepEqual(plan.updates, []);
});
