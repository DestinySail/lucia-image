import assert from "node:assert/strict";
import { test } from "node:test";
import { createAdminToken } from "../_shared/auth.js";
import { INDEX_KEY } from "../_shared/meta-index.js";
import { onRequestDelete, onRequestPatch } from "./collections.js";

const COLLECTIONS_KEY = "collections/_index.json";

const imageMeta = (id, collectionIds, visibility = "public") => ({
  id,
  name: `${id}.jpg`,
  uploadedAt: "2026-01-01T00:00:00.000Z",
  imageKey: `images/${id}/${id}.jpg`,
  thumbnailKey: `thumbs/${id}/${id}.jpg`,
  tags: [],
  collectionIds,
  visibility,
  hidden: false,
  contentType: "image/jpeg",
});

const indexEntry = (id, collectionIds, visibility = "public") => ({
  id,
  name: `${id}.jpg`,
  uploadedAt: "2026-01-01T00:00:00.000Z",
  tags: [],
  collectionIds,
  visibility,
  hidden: false,
});

function createBucket({ failMetaKeys = new Set() } = {}) {
  const objects = new Map();
  return {
    objects,
    failMetaKeys,
    async put(key, body) {
      let value = body;
      if (body instanceof ReadableStream) value = new Uint8Array(await new Response(body).arrayBuffer());
      if (failMetaKeys.has(key)) throw new Error("simulated meta write failure");
      objects.set(key, value);
    },
    async get(key) {
      if (!objects.has(key)) return null;
      const value = objects.get(key);
      return { json: async () => JSON.parse(String(value)) };
    },
    async delete(key) {
      objects.delete(key);
    },
    async list({ prefix }) {
      return {
        objects: [...objects.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })),
        truncated: false,
      };
    },
  };
}

function seed({ collectionVisibility = "public", members = ["img-1", "img-2", "img-3"], withIndex = true } = {}) {
  const bucket = createBucket();
  bucket.objects.set(COLLECTIONS_KEY, JSON.stringify([
    { id: "col-1", name: "公开合集", visibility: collectionVisibility, createdAt: "2026-01-01T00:00:00.000Z" },
  ]));
  for (const id of members) {
    bucket.objects.set(`meta/${id}.json`, JSON.stringify(imageMeta(id, ["col-1"], collectionVisibility)));
  }
  if (withIndex) {
    bucket.objects.set(INDEX_KEY, JSON.stringify(members.map((id) => indexEntry(id, ["col-1"], collectionVisibility))));
  }
  return bucket;
}

async function patchCollection(bucket, body) {
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };
  const token = await createAdminToken(env);
  return onRequestPatch({
    request: new Request("https://example.com/api/collections", {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-admin-token": token },
      body: JSON.stringify(body),
    }),
    env,
  });
}

async function deleteCollection(bucket, body) {
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };
  const token = await createAdminToken(env);
  return onRequestDelete({
    request: new Request("https://example.com/api/collections", {
      method: "DELETE",
      headers: { "content-type": "application/json", "x-admin-token": token },
      body: JSON.stringify(body),
    }),
    env,
  });
}

const storedMeta = (bucket, id) => JSON.parse(String(bucket.objects.get(`meta/${id}.json`)));
const storedIndex = (bucket) => JSON.parse(String(bucket.objects.get(INDEX_KEY)));
const storedCollections = (bucket) => JSON.parse(String(bucket.objects.get(COLLECTIONS_KEY)));

test("collection visibility cascade updates every member meta and the aggregate index", async () => {
  const bucket = seed();
  const response = await patchCollection(bucket, { id: "col-1", visibility: "private" });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.collection.visibility, "private");
  assert.equal(body.updated, 3);
  for (const id of ["img-1", "img-2", "img-3"]) {
    assert.equal(storedMeta(bucket, id).visibility, "private", `${id} meta should be private`);
  }
  assert.ok(storedIndex(bucket).every((entry) => entry.visibility === "private"), "index should mirror member visibility");
});

test("renaming without changing visibility does not touch member meta", async () => {
  const bucket = seed();
  const writes = [];
  const originalPut = bucket.put.bind(bucket);
  bucket.put = async (key, value) => {
    writes.push(key);
    return originalPut(key, value);
  };

  const response = await patchCollection(bucket, { id: "col-1", name: "改名后" });

  assert.equal(response.status, 200);
  assert.deepEqual(writes, [COLLECTIONS_KEY], "a rename should only rewrite the collection index");
});

test("collection visibility conflicts are rejected before anything is written", async () => {
  const bucket = createBucket();
  bucket.objects.set(COLLECTIONS_KEY, JSON.stringify([
    { id: "col-1", name: "A", visibility: "public" },
    { id: "col-2", name: "B", visibility: "public" },
  ]));
  bucket.objects.set("meta/img-1.json", JSON.stringify(imageMeta("img-1", ["col-1", "col-2"], "public")));
  bucket.objects.set(INDEX_KEY, JSON.stringify([indexEntry("img-1", ["col-1", "col-2"], "public")]));
  const before = String(bucket.objects.get("meta/img-1.json"));

  const response = await patchCollection(bucket, { id: "col-1", visibility: "private" });

  assert.equal(response.status, 409);
  assert.equal(String(bucket.objects.get("meta/img-1.json")), before, "a 409 must not leave partial writes behind");
  assert.equal(storedCollections(bucket)[0].visibility, "public", "the intent must not be persisted on 409");
});

test("cascade persists the intent first so a retry converges after a member write fails", async () => {
  const bucket = seed();
  bucket.failMetaKeys.add("meta/img-2.json");

  const first = await patchCollection(bucket, { id: "col-1", visibility: "private" });
  const firstBody = await first.json();

  assert.equal(first.status, 500, "a partial cascade must not report success");
  assert.equal(firstBody.updated, 2);
  assert.deepEqual(firstBody.failed.map((entry) => entry.key), ["meta/img-2.json"]);
  assert.equal(storedCollections(bucket)[0].visibility, "private", "the intent must be persisted before member writes");
  assert.equal(storedMeta(bucket, "img-2").visibility, "public", "the failed member keeps its old value");

  bucket.failMetaKeys.delete("meta/img-2.json");
  const retry = await patchCollection(bucket, { id: "col-1", visibility: "private" });
  assert.equal(retry.status, 200);
  for (const id of ["img-1", "img-2", "img-3"]) {
    assert.equal(storedMeta(bucket, id).visibility, "private", `retry should converge ${id}`);
  }
});

test("deleting a collection removes its id from every member meta", async () => {
  const bucket = seed();
  const response = await deleteCollection(bucket, { id: "col-1" });

  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
  for (const id of ["img-1", "img-2", "img-3"]) {
    assert.deepEqual(storedMeta(bucket, id).collectionIds, [], `${id} should drop the deleted collection`);
  }
  assert.deepEqual(storedCollections(bucket), []);
});

test("deleting a collection still scans meta via list when the aggregate index is invalid", async () => {
  const bucket = seed({ withIndex: false });
  bucket.objects.set(INDEX_KEY, JSON.stringify("not-an-array"));

  const response = await deleteCollection(bucket, { id: "col-1" });

  assert.equal(response.status, 200);
  for (const id of ["img-1", "img-2", "img-3"]) {
    assert.deepEqual(storedMeta(bucket, id).collectionIds, [], `${id} should be fixed through the list fallback`);
  }
});

test("deleting a collection keeps the collection when a member write fails so a retry converges", async () => {
  const bucket = seed();
  bucket.failMetaKeys.add("meta/img-2.json");

  const first = await deleteCollection(bucket, { id: "col-1" });
  const firstBody = await first.json();

  assert.equal(first.status, 500);
  assert.deepEqual(firstBody.failed.map((entry) => entry.key), ["meta/img-2.json"]);
  assert.equal(storedCollections(bucket).length, 1, "the collection must stay visible to make a retry possible");

  bucket.failMetaKeys.delete("meta/img-2.json");
  const retry = await deleteCollection(bucket, { id: "col-1" });

  assert.equal(retry.status, 200);
  for (const id of ["img-1", "img-2", "img-3"]) {
    assert.deepEqual(storedMeta(bucket, id).collectionIds, [], `retry should clean ${id}`);
  }
  assert.deepEqual(storedCollections(bucket), []);
});

test("member reads are batched instead of serialized", async () => {
  const members = Array.from({ length: 65 }, (_, index) => `img-${index}`);
  const bucket = seed({ members });
  let concurrent = 0;
  let peak = 0;
  const originalGet = bucket.get.bind(bucket);
  bucket.get = async (key) => {
    concurrent += 1;
    peak = Math.max(peak, concurrent);
    const value = await originalGet(key);
    concurrent -= 1;
    return value;
  };

  const response = await patchCollection(bucket, { id: "col-1", visibility: "private" });

  assert.equal(response.status, 200);
  assert.ok(peak > 1, `member reads should run concurrently, peak concurrency was ${peak}`);
  assert.ok(peak <= 20, `concurrency must stay within the batch size, peak was ${peak}`);
});
