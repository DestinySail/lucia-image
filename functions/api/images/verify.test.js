import assert from "node:assert/strict";
import { test } from "node:test";
import { createAdminToken } from "../../_shared/auth.js";
import { INDEX_KEY, INDEX_STAMP_KEY } from "../../_shared/meta-index.js";
import { onRequestGet, onRequestPost } from "./index.js";

const jpeg = (marker = 0) => new Uint8Array([0xff, 0xd8, 0xff, marker]);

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

function createBucket(seed = [], { failGets = [] } = {}) {
  const store = new Map(seed.map(([key, value]) => [key, typeof value === "string" ? value : JSON.stringify(value)]));
  const puts = [];
  const hooks = { failGets: new Set(failGets), beforeList: async () => {} };
  return {
    store,
    puts,
    hooks,
    async get(key) {
      if (hooks.failGets.has(key)) throw new Error("simulated R2 read failure");
      if (!store.has(key)) return null;
      const value = store.get(key);
      return { json: async () => JSON.parse(value) };
    },
    async put(key, body) {
      let value = body;
      if (body instanceof ReadableStream) value = new Uint8Array(await new Response(body).arrayBuffer());
      puts.push(key);
      store.set(key, typeof value === "string" ? value : JSON.stringify(value));
    },
    async delete(key) {
      store.delete(key);
    },
    async list({ prefix }) {
      const objects = [...store.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key }));
      // 先取快照再等待：模拟"重建在飞时手里的快照已经过时"。
      await hooks.beforeList();
      return { objects, truncated: false };
    },
  };
}

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

async function waitUntil(check, label) {
  for (let attempt = 0; attempt < 2000; attempt += 1) {
    if (check()) return;
    await new Promise((done) => setTimeout(done, 1));
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function silenced(method, run) {
  const original = console[method];
  console[method] = () => {};
  try {
    return await run();
  } finally {
    console[method] = original;
  }
}

async function adminRequest(env, url, init = {}) {
  return new Request(url, {
    ...init,
    headers: { "x-admin-token": await createAdminToken(env), ...(init.headers || {}) },
  });
}

function batchForm(names) {
  const form = new FormData();
  form.set("manifest", JSON.stringify(names.map((_, index) => ({
    clientId: `client-${index}`,
    width: 100 + index,
    height: 200 + index,
  }))));
  names.forEach((name, index) => {
    form.set(`image-${index}`, new File([jpeg(index)], name, { type: "image/jpeg" }));
    form.set(`thumbnail-${index}`, new File([jpeg(index)], "thumbnail.jpg", { type: "image/jpeg" }));
  });
  return form;
}

test("verify reports an index entry missing from metadata as drift (C5 / B-22)", async () => {
  const bucket = createBucket([
    [INDEX_KEY, JSON.stringify([indexItem("image-1"), indexItem("ghost")])],
    [INDEX_STAMP_KEY, JSON.stringify({ count: 2, builtAt: "2026-07-21T00:00:00.000Z" })],
    ["meta/image-1.json", metaFixture("image-1")],
  ]);
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const response = await onRequestGet({
    request: await adminRequest(env, "https://example.com/api/images?verify=1"),
    env,
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: false,
    indexCount: 2,
    metaCount: 1,
    missing: [],
    extra: ["ghost"],
    stamp: { count: 2, builtAt: "2026-07-21T00:00:00.000Z" },
  });
});

test("verify reports metadata missing from the index as drift (C5 / B-22)", async () => {
  const bucket = createBucket([
    [INDEX_KEY, JSON.stringify([indexItem("image-1")])],
    ["meta/image-1.json", metaFixture("image-1")],
    ["meta/image-2.json", metaFixture("image-2")],
  ]);
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const response = await onRequestGet({
    request: await adminRequest(env, "https://example.com/api/images?verify=1"),
    env,
  });
  const data = await response.json();

  assert.equal(data.ok, false);
  assert.equal(data.indexCount, 1);
  assert.equal(data.metaCount, 2, "the index stamp must never be counted as image metadata");
  assert.deepEqual(data.missing, ["image-2"]);
  assert.deepEqual(data.extra, []);
  assert.equal(data.stamp, null, "a missing stamp is reported as null, not as a fake timestamp");
});

test("verify is read-only: it neither rebuilds nor rewrites the index (C5)", async () => {
  const bucket = createBucket([
    [INDEX_KEY, JSON.stringify([indexItem("image-1")])],
    ["meta/image-1.json", metaFixture("image-1")],
  ]);
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };
  const indexBefore = bucket.store.get(INDEX_KEY);

  const response = await onRequestGet({
    request: await adminRequest(env, "https://example.com/api/images?verify=1"),
    env,
  });
  const data = await response.json();

  assert.deepEqual(data.missing, []);
  assert.deepEqual(data.extra, []);
  assert.equal(data.ok, true, "a healthy index reports ok");
  assert.equal(bucket.store.get(INDEX_KEY), indexBefore, "verify must not rewrite the index it is diagnosing");
  assert.equal(bucket.puts.includes(INDEX_KEY), false);
});

test("verify=1 is ignored for anonymous callers instead of leaking index existence (C5)", async () => {
  const bucket = createBucket([
    [INDEX_KEY, JSON.stringify([indexItem("image-1")])],
    ["meta/image-1.json", metaFixture("image-1")],
  ]);
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const response = await onRequestGet({
    request: new Request("https://example.com/api/images?verify=1"),
    env,
  });
  const data = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(data).sort(), ["cursor", "hasMore", "images", "total"]);
  assert.equal(data.total, 1);
  assert.equal("missing" in data, false, "a non-admin must not receive drift diagnostics");
  assert.equal("stamp" in data, false);
});

test("an upload commits its batch even when a list rebuild is already in flight (C2 / B-2)", async () => {
  const bucket = createBucket([["meta/old.json", metaFixture("old")]]);
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };
  const gate = deferred();
  let listCalls = 0;
  let blocked = false;
  bucket.hooks.beforeList = async () => {
    listCalls += 1;
    if (listCalls === 1) {
      blocked = true;
      await gate.promise;
    }
  };

  const listResponsePromise = onRequestGet({
    request: new Request("https://example.com/api/images"),
    env,
  });
  await waitUntil(() => blocked, "the list rebuild to block on its meta scan");

  const uploadResponsePromise = onRequestPost({
    request: await adminRequest(env, "https://example.com/api/images", {
      method: "POST",
      body: batchForm(["new.jpg"]),
    }),
    env,
  });
  // 等 upload 把 meta 落盘：此时它的 commit 已经推进到"等索引"的位置（旧实现是 rebuildIndex，
  // 新实现是 settleIndexBuild）。只有这时放开重建，才复现得出 B-2 的陈旧快照。
  await waitUntil(
    () => [...bucket.store.keys()].some((key) =>
      key.startsWith("meta/") && key !== "meta/old.json" && key !== INDEX_KEY && key !== INDEX_STAMP_KEY),
    "the upload to persist its metadata",
  );

  gate.resolve();
  const [listResponse, uploadResponse] = await Promise.all([listResponsePromise, uploadResponsePromise]);

  assert.equal(listResponse.status, 200);
  assert.equal(uploadResponse.status, 201);
  const index = JSON.parse(bucket.store.get(INDEX_KEY));
  assert.deepEqual(
    index.map((item) => item.name).sort(),
    ["new.jpg", "old.jpg"],
    "the commit must merge its batch after the rebuild instead of trusting the older in-flight snapshot",
  );
  const listAfter = await (await onRequestGet({
    request: await adminRequest(env, "https://example.com/api/images"),
    env,
  })).json();
  assert.equal(listAfter.total, 2, "the uploaded image must be listable right away");
});

test("concurrent uploads inside one isolate never drop each other's index entries (C2 / B-21)", async () => {
  const bucket = createBucket();
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };
  const gate = deferred();
  const state = { blocked: false, used: false };
  const writeToBucket = bucket.put;
  bucket.put = async (key, body) => {
    if (key === INDEX_KEY && !state.used) {
      state.used = true;
      state.blocked = true;
      await gate.promise;
    }
    return writeToBucket.call(bucket, key, body);
  };

  const firstUpload = onRequestPost({
    request: await adminRequest(env, "https://example.com/api/images", { method: "POST", body: batchForm(["a.jpg"]) }),
    env,
  });
  await waitUntil(() => state.blocked, "the first index write to block");

  const secondUpload = onRequestPost({
    request: await adminRequest(env, "https://example.com/api/images", { method: "POST", body: batchForm(["b.jpg"]) }),
    env,
  });
  // 串行化生效时第二个 commit 只能排队；串行化失效时它会在这段时间里完整跑一遍（读空索引 → 写整份），
  // 随后被第一个 commit 的写入覆盖 —— 于是索引里只剩一批。
  await new Promise((done) => setTimeout(done, 50));

  gate.resolve();
  const [firstResponse, secondResponse] = await Promise.all([firstUpload, secondUpload]);

  assert.equal(firstResponse.status, 201);
  assert.equal(secondResponse.status, 201);
  assert.deepEqual(
    JSON.parse(bucket.store.get(INDEX_KEY)).map((item) => item.name).sort(),
    ["a.jpg", "b.jpg"],
    "both batches must survive the shared read-modify-write of the aggregate index",
  );
});

test("a read failure during the list rebuild reports unavailable instead of serving a shrunken list (C1)", async () => {
  const bucket = createBucket([
    ["meta/image-1.json", metaFixture("image-1")],
    ["meta/broken.json", metaFixture("broken")],
  ], { failGets: ["meta/broken.json"] });
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };
  const response = await silenced("error", () =>
    onRequestGet({ request: new Request("https://example.com/api/images"), env }));

  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "Image index unavailable" });
  assert.equal(bucket.puts.includes(INDEX_KEY), false, "an aborted rebuild must not persist a partial index");
  assert.equal(bucket.store.has(INDEX_KEY), false);
});

test("a public meta inside a private collection never reaches the anonymous list (C4 / B-12)", async () => {
  const bucket = createBucket([
    ["collections/_index.json", JSON.stringify([{ id: "collection-1", name: "私密", visibility: "private" }])],
    ["meta/image-1.json", metaFixture("image-1", { visibility: "public", collectionIds: ["collection-1"] })],
    ["meta/image-2.json", metaFixture("image-2", { visibility: "public" })],
  ]);
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const response = await silenced("warn", () =>
    onRequestGet({ request: new Request("https://example.com/api/images"), env }));
  const data = await response.json();

  assert.deepEqual(data.images.map((item) => item.id), ["image-2"]);
  assert.equal(
    JSON.parse(bucket.store.get("meta/image-1.json")).visibility,
    "private",
    "the rebuild must heal the ACL truth source, not only the list projection",
  );
});
