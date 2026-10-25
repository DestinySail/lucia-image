import assert from "node:assert/strict";
import { test } from "node:test";
import { isImageIndex } from "./image-projection.js";
import { INDEX_KEY, patchIndexItem, readIndex, rebuildIndex, writeIndex } from "./meta-index.js";

function memoryBucket(seed = new Map()) {
  const store = new Map(seed);
  return {
    store,
    get: async (key) => {
      if (!store.has(key)) return null;
      const value = store.get(key);
      return {
        json: async () => (typeof value === "string" ? JSON.parse(value) : structuredClone(value)),
      };
    },
    put: async (key, body) => {
      store.set(key, typeof body === "string" ? body : String(body));
    },
    delete: async (key) => {
      store.delete(key);
    },
    list: async ({ prefix }) => ({
      objects: [...store.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })),
      truncated: false,
    }),
  };
}

test("readIndex returns null for missing or invalid JSON arrays", async () => {
  const empty = { IMAGE_BUCKET: memoryBucket() };
  assert.equal(await readIndex(empty), null);

  const bad = { IMAGE_BUCKET: memoryBucket(new Map([["meta/_index.json", "{\"nope\":true}"]])) };
  assert.equal(await readIndex(bad), null);
});

test("readIndex rejects indexes missing collection and access fields", async () => {
  const invalidIndexes = [
    [{ id: "a", visibility: "private", hidden: false }],
    [{ id: "a", collectionIds: [null], visibility: "private", hidden: false }],
    [{ id: "a", collectionIds: [], visibility: "legacy", hidden: false }],
    [{ id: "a", collectionIds: [], visibility: "public" }],
  ];

  for (const items of invalidIndexes) {
    const env = { IMAGE_BUCKET: memoryBucket(new Map([["meta/_index.json", items]])) };
    assert.equal(await readIndex(env), null);
  }
});

test("rebuildIndex replaces an invalid legacy index through the shared projection", async () => {
  const bucket = memoryBucket(new Map([
    ["meta/_index.json", [{ id: "image-1" }]],
    ["meta/image-1.json", {
      id: "image-1",
      name: "photo.jpg",
      size: 1024,
      collectionIds: ["collection-1"],
      visibility: "public",
      hidden: true,
      width: null,
      height: null,
      uploadedAt: "2026-07-21T00:00:00.000Z",
      contentType: "image/jpeg",
    }],
  ]));
  const env = { IMAGE_BUCKET: bucket };

  assert.equal(await readIndex(env), null);
  const rebuilt = await rebuildIndex(env);

  assert.deepEqual(rebuilt.map(({ id, collectionIds, visibility, hidden }) => ({
    id,
    collectionIds,
    visibility,
    hidden,
  })), [{
    id: "image-1",
    collectionIds: ["collection-1"],
    visibility: "public",
    hidden: true,
  }]);
  assert.deepEqual(await readIndex(env), rebuilt);
});

test("rebuildIndex normalizes legacy metadata so the written index stays valid", async () => {
  // 历史 meta 缺 name / uploadedAt：投影必须补成字符串。否则重建出的索引过不了 isImageIndex，
  // readIndex 每次都判无效 → 每次 list 都全量重建（无限重建循环）。
  const bucket = memoryBucket(new Map([
    ["meta/legacy.json", { id: "legacy", collectionIds: [], visibility: "private", hidden: false }],
  ]));
  const env = { IMAGE_BUCKET: bucket };

  const rebuilt = await rebuildIndex(env);

  assert.equal(isImageIndex(rebuilt), true);
  assert.equal(rebuilt[0].name, "");
  assert.equal(rebuilt[0].uploadedAt, "");
  assert.ok(bucket.store.get(INDEX_KEY), "rebuild must persist the index");
  const reread = await readIndex(env);
  assert.equal(isImageIndex(reread), true, "the persisted index must still validate, otherwise every list rebuilds");
  assert.deepEqual(
    reread.map(({ id, name, uploadedAt }) => ({ id, name, uploadedAt })),
    [{ id: "legacy", name: "", uploadedAt: "" }],
  );
});

test("patchIndexItem updates a single entry and leaves others intact", async () => {
  const items = [
    { id: "a", name: "a.jpg", uploadedAt: "2026-07-21T00:00:00.000Z", tags: [], collectionIds: [], visibility: "private", hidden: false },
    { id: "b", name: "b.jpg", uploadedAt: "2026-07-21T00:00:00.000Z", tags: ["old"], collectionIds: [], visibility: "public", hidden: false },
  ];
  const env = { IMAGE_BUCKET: memoryBucket() };
  await writeIndex(env, items);

  assert.equal(await patchIndexItem(env, "b", { tags: ["new"] }), true);
  const next = await readIndex(env);
  assert.deepEqual(next.find((item) => item.id === "b").tags, ["new"]);
  assert.deepEqual(next.find((item) => item.id === "a").tags, []);
});

test("patchIndexItem returns false when the index or id is missing", async () => {
  const env = { IMAGE_BUCKET: memoryBucket() };
  assert.equal(await patchIndexItem(env, "missing", { tags: [] }), false);

  await writeIndex(env, [{
    id: "a",
    name: "a.jpg",
    uploadedAt: "2026-07-21T00:00:00.000Z",
    tags: [],
    collectionIds: [],
    visibility: "private",
    hidden: false,
  }]);
  assert.equal(await patchIndexItem(env, "missing", { tags: ["x"] }), false);
});
