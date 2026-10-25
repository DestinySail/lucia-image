import assert from "node:assert/strict";
import { test } from "node:test";
import { isImageIndex } from "./image-projection.js";
import {
  INDEX_KEY,
  INDEX_STAMP_KEY,
  listMetaKeys,
  readIndex,
  rebuildIndex,
  writeIndex,
} from "./meta-index.js";

function metaFixture(id, overrides = {}) {
  return {
    id,
    name: `${id}.jpg`,
    imageKey: `images/${id}/${id}.jpg`,
    thumbnailKey: `thumbs/${id}/${id}.jpg`,
    contentType: "image/jpeg",
    thumbnailContentType: "image/jpeg",
    size: 1024,
    thumbnailSize: 128,
    tags: [],
    collectionIds: [],
    visibility: "private",
    hidden: false,
    uploadedAt: "2026-07-21T00:00:00.000Z",
    ...overrides,
  };
}

function memoryBucket(seed = [], { failGets = [], failPuts = [] } = {}) {
  const store = new Map(seed.map(([key, value]) => [key, typeof value === "string" ? value : JSON.stringify(value)]));
  const puts = [];
  const lists = [];
  return {
    store,
    puts,
    lists,
    async get(key) {
      if (failGets.includes(key)) throw new Error("simulated R2 read failure");
      if (!store.has(key)) return null;
      const value = store.get(key);
      return { json: async () => JSON.parse(value) };
    },
    async put(key, body) {
      if (failPuts.includes(key)) throw new Error("simulated R2 write failure");
      puts.push(key);
      store.set(key, typeof body === "string" ? body : String(body));
    },
    async delete(key) {
      store.delete(key);
    },
    async list({ prefix }) {
      lists.push(prefix);
      return {
        objects: [...store.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })),
        truncated: false,
      };
    },
  };
}

function captureConsole(method) {
  const original = console[method];
  const messages = [];
  console[method] = (...args) => messages.push(args.map(String).join(" "));
  return {
    messages,
    restore() {
      console[method] = original;
    },
  };
}

const validIndexItem = (id, overrides = {}) => ({
  id,
  name: `${id}.jpg`,
  uploadedAt: "2026-07-21T00:00:00.000Z",
  tags: [],
  collectionIds: [],
  visibility: "public",
  hidden: false,
  ...overrides,
});

test("rebuildIndex aborts without overwriting the index when one meta read fails (C1 / B-3)", async () => {
  const previous = [validIndexItem("image-1")];
  const bucket = memoryBucket([
    [INDEX_KEY, JSON.stringify(previous)],
    ["meta/image-1.json", metaFixture("image-1", { visibility: "public" })],
    ["meta/image-2.json", metaFixture("image-2", { visibility: "public" })],
    ["meta/broken.json", metaFixture("broken", { visibility: "public" })],
  ], { failGets: ["meta/broken.json"] });
  const env = { IMAGE_BUCKET: bucket };
  const errors = captureConsole("error");

  let rebuilt;
  try {
    rebuilt = await rebuildIndex(env);
  } finally {
    errors.restore();
  }

  assert.equal(rebuilt, null, "a failed rebuild must report the abort instead of returning a partial index");
  assert.equal(bucket.store.get(INDEX_KEY), JSON.stringify(previous), "the previous index must stay byte-identical");
  assert.equal(bucket.puts.includes(INDEX_KEY), false, "an aborted rebuild must not write the aggregate index");
  assert.deepEqual(await readIndex(env), previous, "the next list request must still read the old index");
  assert.ok(
    errors.messages.some((line) => line.includes("meta/broken.json")),
    "the failing meta key must be logged so the drift is observable",
  );
});

test("rebuildIndex aborts on malformed metadata instead of silently dropping the image (C1 / B-3)", async () => {
  const previous = [validIndexItem("image-1")];
  const bucket = memoryBucket([
    [INDEX_KEY, JSON.stringify(previous)],
    ["meta/image-1.json", metaFixture("image-1", { visibility: "public" })],
    ["meta/corrupt.json", "{ this is not json"],
  ]);
  const env = { IMAGE_BUCKET: bucket };
  const errors = captureConsole("error");

  let rebuilt;
  try {
    rebuilt = await rebuildIndex(env);
  } finally {
    errors.restore();
  }

  assert.equal(rebuilt, null);
  assert.equal(bucket.store.get(INDEX_KEY), JSON.stringify(previous), "a corrupt meta must not shrink the index");
  assert.ok(errors.messages.some((line) => line.includes("meta/corrupt.json")));
});

test("rebuildIndex keeps the old index when a healed meta write fails (C4 ordering)", async () => {
  const previous = [validIndexItem("image-1")];
  const bucket = memoryBucket([
    [INDEX_KEY, JSON.stringify(previous)],
    ["collections/_index.json", JSON.stringify([{ id: "collection-1", name: "私密", visibility: "private" }])],
    ["meta/image-1.json", metaFixture("image-1", { visibility: "public", collectionIds: ["collection-1"] })],
  ], { failPuts: ["meta/image-1.json"] });
  const env = { IMAGE_BUCKET: bucket };
  const errors = captureConsole("error");

  let rebuilt;
  try {
    rebuilt = await rebuildIndex(env);
  } finally {
    errors.restore();
  }

  assert.equal(rebuilt, null, "meta must be written before the index; a failed meta write aborts the rebuild");
  assert.equal(bucket.store.get(INDEX_KEY), JSON.stringify(previous), "the old index must survive the abort");
  assert.equal(bucket.puts.includes(INDEX_KEY), false);
});

test("concurrent rebuilds inside one isolate scan meta once (C2)", async () => {
  const bucket = memoryBucket([
    ["meta/image-1.json", metaFixture("image-1", { visibility: "public" })],
    ["meta/image-2.json", metaFixture("image-2", { visibility: "public" })],
  ]);
  const env = { IMAGE_BUCKET: bucket };

  const [first, second] = await Promise.all([rebuildIndex(env), rebuildIndex(env)]);

  assert.deepEqual(first.map((item) => item.id), ["image-1", "image-2"]);
  assert.equal(second, first, "the second caller must reuse the in-flight rebuild result");
  assert.equal(bucket.lists.filter((prefix) => prefix === "meta/").length, 1, "meta must be scanned exactly once");
  assert.equal(isImageIndex(await readIndex(env)), true);
});

test("a private collection forces its member private in both meta and the index (C4 / B-12)", async () => {
  const bucket = memoryBucket([
    ["collections/_index.json", JSON.stringify([{ id: "collection-1", name: "私密", visibility: "private" }])],
    ["meta/image-1.json", metaFixture("image-1", { visibility: "public", collectionIds: ["collection-1"] })],
  ]);
  const env = { IMAGE_BUCKET: bucket };
  const warnings = captureConsole("warn");

  let rebuilt;
  try {
    rebuilt = await rebuildIndex(env);
  } finally {
    warnings.restore();
  }

  assert.equal(rebuilt[0].visibility, "private");
  assert.equal(JSON.parse(bucket.store.get("meta/image-1.json")).visibility, "private", "ACL truth is per-image meta");
  assert.deepEqual((await readIndex(env)).map((item) => item.visibility), ["private"]);
  assert.ok(warnings.messages.some((line) => line.includes("healed")), "self-healing must be observable in logs");
});

test("members of public collections stay public without rewriting meta (C4)", async () => {
  const bucket = memoryBucket([
    ["collections/_index.json", JSON.stringify([
      { id: "collection-1", name: "公开一", visibility: "public" },
      { id: "collection-2", name: "公开二", visibility: "public" },
    ])],
    ["meta/image-1.json", metaFixture("image-1", {
      visibility: "public",
      collectionIds: ["collection-1", "collection-2"],
    })],
  ]);
  const env = { IMAGE_BUCKET: bucket };

  const rebuilt = await rebuildIndex(env);

  assert.equal(rebuilt[0].visibility, "public");
  assert.equal(bucket.puts.includes("meta/image-1.json"), false, "no drift means no metadata write amplification");
});

test("mixed collection visibility converges to the restrictive side (C4)", async () => {
  const bucket = memoryBucket([
    ["collections/_index.json", JSON.stringify([
      { id: "collection-public", name: "公开", visibility: "public" },
      { id: "collection-private", name: "私密", visibility: "private" },
    ])],
    ["meta/image-1.json", metaFixture("image-1", {
      visibility: "public",
      collectionIds: ["collection-public", "collection-private"],
    })],
  ]);
  const env = { IMAGE_BUCKET: bucket };

  const rebuilt = await rebuildIndex(env);

  assert.equal(rebuilt[0].visibility, "private", "a conflicting membership must fail closed, never open");
  assert.equal(JSON.parse(bucket.store.get("meta/image-1.json")).visibility, "private");
});

test("a missing or corrupt collections index never changes per-image visibility (C4)", async () => {
  const missing = memoryBucket([
    ["meta/image-1.json", metaFixture("image-1", { visibility: "public", collectionIds: ["collection-1"] })],
  ]);
  const corrupt = memoryBucket([
    ["collections/_index.json", "{\"not\":\"an array\"}"],
    ["meta/image-1.json", metaFixture("image-1", { visibility: "public", collectionIds: ["collection-1"] })],
  ]);
  const errors = captureConsole("error");
  let rebuiltMissing;
  let rebuiltCorrupt;
  try {
    rebuiltMissing = await rebuildIndex({ IMAGE_BUCKET: missing });
    rebuiltCorrupt = await rebuildIndex({ IMAGE_BUCKET: corrupt });
  } finally {
    errors.restore();
  }

  assert.equal(rebuiltMissing[0].visibility, "public", "a missing collections index must not downgrade images");
  assert.equal(missing.puts.includes("meta/image-1.json"), false);
  assert.equal(rebuiltCorrupt[0].visibility, "public", "a corrupt collections index must not downgrade images");
  assert.equal(corrupt.puts.includes("meta/image-1.json"), false);
  assert.ok(errors.messages.some((line) => line.includes("not an array")), "the corrupt index must be logged");
});

test("dangling collection ids keep the per-image visibility (C4)", async () => {
  const bucket = memoryBucket([
    ["collections/_index.json", JSON.stringify([])],
    ["meta/image-1.json", metaFixture("image-1", { visibility: "public", collectionIds: ["deleted-collection"] })],
  ]);

  const rebuilt = await rebuildIndex({ IMAGE_BUCKET: bucket });

  assert.equal(rebuilt[0].visibility, "public", "a membership whose collection is gone must not lock the image down");
  assert.equal(bucket.puts.includes("meta/image-1.json"), false);
});

test("writeIndex records a separate stamp and keeps the aggregate index a plain array (C5)", async () => {
  const bucket = memoryBucket();
  const env = { IMAGE_BUCKET: bucket };
  const items = [validIndexItem("image-1"), validIndexItem("image-2", { uploadedAt: "2026-07-22T00:00:00.000Z" })];

  await writeIndex(env, items);

  const stored = JSON.parse(bucket.store.get(INDEX_KEY));
  assert.equal(Array.isArray(stored), true, "readIndex / isImageIndex must keep working on a bare array");
  assert.equal(stored.length, 2);

  const stamp = JSON.parse(bucket.store.get(INDEX_STAMP_KEY));
  assert.deepEqual(Object.keys(stamp).sort(), ["builtAt", "count"]);
  assert.equal(stamp.count, 2);
  assert.equal(typeof stamp.builtAt, "string");
  assert.equal(Number.isNaN(Date.parse(stamp.builtAt)), false, "builtAt must be an ISO timestamp");
});

test("listMetaKeys never reports the aggregate index or its stamp as image metadata (C5)", async () => {
  const bucket = memoryBucket();
  const env = { IMAGE_BUCKET: bucket };
  await writeIndex(env, [validIndexItem("image-1")]);
  await bucket.put("meta/image-1.json", JSON.stringify(metaFixture("image-1", { visibility: "public" })));
  await bucket.put("meta/image-2.json", JSON.stringify(metaFixture("image-2")));

  assert.deepEqual(await listMetaKeys(env), ["meta/image-1.json", "meta/image-2.json"]);
  assert.equal(isImageIndex(await readIndex(env)), true, "the stamp must not leak into the projected index");
});
