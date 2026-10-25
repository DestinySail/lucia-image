import assert from "node:assert/strict";
import { test } from "node:test";
import { createAdminToken } from "../_shared/auth.js";
import { INDEX_KEY, INDEX_STAMP_KEY } from "../_shared/meta-index.js";
import { onRequestGet as listImages } from "./images/index.js";
import { onRequestGet } from "./health.js";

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
    visibility: "public",
    hidden: false,
    uploadedAt: "2026-07-21T00:00:00.000Z",
    ...overrides,
  };
}

const indexItem = (id, overrides = {}) => ({
  id,
  name: `${id}.jpg`,
  uploadedAt: "2026-07-21T00:00:00.000Z",
  tags: [],
  collectionIds: [],
  visibility: "public",
  hidden: false,
  ...overrides,
});

function createBucket(seed = []) {
  const objects = new Map(seed.map(([key, value]) => [key, typeof value === "string" ? value : JSON.stringify(value)]));
  const puts = [];
  return {
    objects,
    puts,
    async get(key) {
      if (!objects.has(key)) return null;
      const value = objects.get(key);
      return { json: async () => JSON.parse(value) };
    },
    async put(key, body) {
      puts.push(key);
      objects.set(key, typeof body === "string" ? body : JSON.stringify(body));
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

async function healthRequest(env, headers = {}) {
  return new Request("https://example.com/api/health", { headers });
}

test("health reports a clean index for admins (D3)", async () => {
  const bucket = createBucket([
    [INDEX_KEY, JSON.stringify([indexItem("image-1", { tags: ["风景"] }), indexItem("image-2")])],
    [INDEX_STAMP_KEY, JSON.stringify({ count: 2, builtAt: "2026-07-21T00:00:00.000Z" })],
    ["meta/image-1.json", metaFixture("image-1", { tags: ["风景"] })],
    ["meta/image-2.json", metaFixture("image-2")],
  ]);
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const response = await onRequestGet({
    request: await healthRequest(env, { "x-admin-token": await createAdminToken(env) }),
    env,
  });
  const data = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(data).sort(), [
    "checkedAt", "drift", "indexCount", "metaCount", "ok", "stamp", "tagsMissing",
  ]);
  assert.equal(data.ok, true);
  assert.equal(data.indexCount, 2);
  assert.equal(data.metaCount, 2);
  assert.deepEqual(data.drift, { missing: [], extra: [] });
  assert.deepEqual(data.stamp, { count: 2, builtAt: "2026-07-21T00:00:00.000Z" });
  assert.equal(data.tagsMissing, 1, "index entries carry tags, so the missing-tag count is exact and free");
  assert.equal(Number.isNaN(Date.parse(data.checkedAt)), false);
});

test("health reports drifted index entries in both directions (D3)", async () => {
  const bucket = createBucket([
    [INDEX_KEY, JSON.stringify([indexItem("image-1"), indexItem("ghost")])],
    ["meta/image-1.json", metaFixture("image-1")],
    ["meta/image-2.json", metaFixture("image-2")],
  ]);
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const response = await onRequestGet({
    request: await healthRequest(env, { "x-admin-token": await createAdminToken(env) }),
    env,
  });
  const data = await response.json();

  assert.equal(data.ok, false);
  assert.equal(data.indexCount, 2);
  assert.equal(data.metaCount, 2);
  assert.deepEqual(data.drift.missing, ["image-2"], "metadata the index forgot");
  assert.deepEqual(data.drift.extra, ["ghost"], "index entries without metadata");
  assert.equal(data.stamp, null, "a missing stamp is reported as null, never as a fake timestamp");
});

test("health reports a missing index honestly instead of rebuilding it (D3)", async () => {
  const bucket = createBucket([
    ["meta/image-1.json", metaFixture("image-1")],
    ["meta/image-2.json", metaFixture("image-2")],
  ]);
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const response = await onRequestGet({
    request: await healthRequest(env, { "x-admin-token": await createAdminToken(env) }),
    env,
  });
  const data = await response.json();

  assert.equal(data.ok, false);
  assert.equal(data.indexCount, 0);
  assert.equal(data.metaCount, 2);
  assert.deepEqual(data.drift.missing, ["image-1", "image-2"]);
  assert.deepEqual(data.drift.extra, []);
  assert.equal(data.tagsMissing, null, "without an index there is no honest tags estimate; never fake a 0");
  assert.equal(bucket.puts.length, 0, "health must never write (no rebuild, no invalidation)");
  assert.equal(bucket.objects.has(INDEX_KEY), false);
});

test("health treats an invalid index as missing metadata, not as a rebuild trigger (D3)", async () => {
  const legacy = JSON.stringify([{ id: "image-1" }]);
  const bucket = createBucket([
    [INDEX_KEY, legacy],
    ["meta/image-1.json", metaFixture("image-1")],
  ]);
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const response = await onRequestGet({
    request: await healthRequest(env, { "x-admin-token": await createAdminToken(env) }),
    env,
  });
  const data = await response.json();

  assert.equal(data.indexCount, 0);
  assert.deepEqual(data.drift.missing, ["image-1"]);
  assert.equal(bucket.puts.length, 0, "a diagnosis must not mutate the object it diagnoses");
  assert.equal(bucket.objects.get(INDEX_KEY), legacy);
});

test("health and images?verify=1 agree on one drift definition (D3)", async () => {
  const bucket = createBucket([
    [INDEX_KEY, JSON.stringify([indexItem("image-1"), indexItem("ghost")])],
    [INDEX_STAMP_KEY, JSON.stringify({ count: 2, builtAt: "2026-07-21T00:00:00.000Z" })],
    ["meta/image-1.json", metaFixture("image-1")],
    ["meta/image-2.json", metaFixture("image-2")],
  ]);
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };
  const token = await createAdminToken(env);

  const health = await (await onRequestGet({
    request: new Request("https://example.com/api/health", { headers: { "x-admin-token": token } }),
    env,
  })).json();
  const verify = await (await listImages({
    request: new Request("https://example.com/api/images?verify=1", { headers: { "x-admin-token": token } }),
    env,
  })).json();

  assert.deepEqual(health.drift, { missing: verify.missing, extra: verify.extra });
  assert.equal(health.indexCount, verify.indexCount);
  assert.equal(health.metaCount, verify.metaCount);
  assert.equal(health.stamp.builtAt, verify.stamp.builtAt);
  assert.equal(health.ok, verify.ok, "two endpoints must never disagree about whether the index is healthy");
});

test("non-admin health requests get a quiet 404, never a 401 (D3)", async () => {
  const bucket = createBucket([
    [INDEX_KEY, JSON.stringify([indexItem("image-1")])],
    ["meta/image-1.json", metaFixture("image-1")],
  ]);
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  for (const headers of [
    {},
    { "x-admin-password": "secret" },
    { "x-admin-token": "expired.deadbeef" },
  ]) {
    const response = await onRequestGet({ request: await healthRequest(env, headers), env });
    assert.equal(response.status, 404, "401 would advertise that a protected endpoint exists");
    assert.deepEqual(await response.json(), { error: "Not found" });
  }
});
