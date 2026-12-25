import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createShareToken, hashShareToken } from "../_shared/access.js";
import { createAdminToken } from "../_shared/auth.js";
import { purgeImageCaches } from "../_shared/cache.js";
import { onRequestGet } from "./large/[id].js";

const originalCaches = globalThis.caches;
const originalFetch = globalThis.fetch;

afterEach(() => {
  if (originalCaches === undefined) delete globalThis.caches;
  else globalThis.caches = originalCaches;
  globalThis.fetch = originalFetch;
});

function createMemoryCache() {
  const entries = new Map();
  let matchCalls = 0;
  let putCalls = 0;
  const cache = {
    entries,
    get matchCalls() {
      return matchCalls;
    },
    get putCalls() {
      return putCalls;
    },
    async match(request) {
      matchCalls += 1;
      const key = typeof request === "string" ? request : request.url;
      return entries.get(key)?.clone() ?? null;
    },
    async put(request, response) {
      putCalls += 1;
      const key = typeof request === "string" ? request : request.url;
      entries.set(key, response.clone());
    },
    async delete(request) {
      const key = typeof request === "string" ? request : request.url;
      return entries.delete(key);
    },
  };
  globalThis.caches = { default: cache };
  return cache;
}

function createBucket(seed = []) {
  const objects = new Map(seed);
  const reads = [];
  return {
    objects,
    reads,
    async get(key) {
      reads.push(key);
      if (!objects.has(key)) return null;
      const value = objects.get(key);
      if (value instanceof Uint8Array) {
        return {
          body: new Response(value).body,
          json: async () => null,
        };
      }
      const parsed = JSON.parse(value);
      return {
        body: new Response(value).body,
        json: async () => parsed,
      };
    },
  };
}

function metaFixture(id, overrides = {}) {
  return {
    id,
    name: `${id}.jpg`,
    imageKey: `images/${id}/${id}.jpg`,
    contentType: "image/jpeg",
    width: 3000,
    height: 2000,
    visibility: "public",
    hidden: false,
    collectionIds: [],
    tags: [],
    uploadedAt: "2026-07-21T00:00:00.000Z",
    ...overrides,
  };
}

test("anonymous access to private and unlisted images returns 404 without checking cache", async () => {
  const cache = createMemoryCache();
  const shareHash = await hashShareToken(createShareToken());
  const bucket = createBucket([
    ["meta/priv.json", JSON.stringify(metaFixture("priv", { visibility: "private" }))],
    ["meta/unlist.json", JSON.stringify(metaFixture("unlist", { visibility: "unlisted", shareTokenHash: shareHash }))],
  ]);
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("fetch must not be called");
  };

  for (const id of ["priv", "unlist"]) {
    const response = await onRequestGet({
      params: { id },
      env,
      request: new Request(`https://example.com/api/large/${id}`),
    });
    assert.equal(response.status, 404);
  }
  assert.equal(cache.matchCalls, 0);
  assert.equal(cache.putCalls, 0);
  assert.equal(fetchCalls, 0);
});

test("public large jpeg/png/avif images use cf.image without cacheEverything/cacheTtl and cache under canonical key", async () => {
  const cases = [
    { id: "jpg-big", contentType: "image/jpeg", width: 2400 },
    { id: "png-unknown", contentType: "image/png", width: undefined },
    { id: "avif-big", contentType: "image/avif", width: 1601 },
  ];

  for (const entry of cases) {
    const cache = createMemoryCache();
    const rawBytes = new Uint8Array([9, 9, 9]);
    const transformedBytes = new Uint8Array([1, 2, 3, 4]);
    const bucket = createBucket([
      [`meta/${entry.id}.json`, JSON.stringify(metaFixture(entry.id, { contentType: entry.contentType, width: entry.width }))],
      [`images/${entry.id}/${entry.id}.jpg`, rawBytes],
    ]);
    const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };
    const fetchCalls = [];
    globalThis.fetch = async (input, init) => {
      fetchCalls.push({ url: String(input), init });
      return new Response(transformedBytes, {
        status: 200,
        headers: { "content-type": "image/webp" },
      });
    };

    const pending = [];
    const response = await onRequestGet({
      params: { id: entry.id },
      env,
      request: new Request(`https://example.com/api/large/${entry.id}?v=123`),
      waitUntil: (promise) => pending.push(promise),
    });
    await Promise.all(pending);

    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/webp");
    assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(response.headers.get("cdn-cache-control"), null);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), transformedBytes);

    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, `https://example.com/api/raw/${entry.id}`);
    assert.deepEqual(fetchCalls[0].init.cf, {
      image: {
        fit: "scale-down",
        format: "webp",
        quality: 82,
        width: 1600,
      },
    });
    assert.equal("cacheEverything" in fetchCalls[0].init.cf, false);
    assert.equal("cacheTtl" in fetchCalls[0].init.cf, false);
    assert.deepEqual([...cache.entries.keys()], [`https://example.com/api/large/${entry.id}`]);
  }
});

test("public gif, webp, and images with width <= 1600 read R2 directly without cf.image", async () => {
  const cases = [
    { id: "gif-1", contentType: "image/gif", width: 3200 },
    { id: "webp-1", contentType: "image/webp", width: 3200 },
    { id: "jpg-small", contentType: "image/jpeg", width: 1600 },
    { id: "png-small", contentType: "image/png", width: 800 },
  ];

  for (const entry of cases) {
    createMemoryCache();
    const rawBytes = new Uint8Array([7, 8, 9]);
    const bucket = createBucket([
      [`meta/${entry.id}.json`, JSON.stringify(metaFixture(entry.id, { contentType: entry.contentType, width: entry.width }))],
      [`images/${entry.id}/${entry.id}.jpg`, rawBytes],
    ]);
    const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      throw new Error("should not transform");
    };

    const pending = [];
    const response = await onRequestGet({
      params: { id: entry.id },
      env,
      request: new Request(`https://example.com/api/large/${entry.id}`),
      waitUntil: (promise) => pending.push(promise),
    });
    await Promise.all(pending);

    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), entry.contentType);
    assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(response.headers.get("cdn-cache-control"), null);
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), rawBytes);
    assert.equal(fetchCalls, 0);
  }
});

test("falls back to R2 original when cf.image fails, returns non-image, or throws", async () => {
  const scenarios = [
    async () => new Response("error", { status: 502 }),
    async () => new Response("<html>err</html>", { status: 200, headers: { "content-type": "text/html" } }),
    async () => {
      throw new Error("network down");
    },
  ];

  for (const handler of scenarios) {
    createMemoryCache();
    const rawBytes = new Uint8Array([5, 4, 3, 2, 1]);
    const bucket = createBucket([
      ["meta/fallback.json", JSON.stringify(metaFixture("fallback", { width: 4000 }))],
      ["images/fallback/fallback.jpg", rawBytes],
    ]);
    const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };
    globalThis.fetch = handler;

    const pending = [];
    const response = await onRequestGet({
      params: { id: "fallback" },
      env,
      request: new Request("https://example.com/api/large/fallback"),
      waitUntil: (promise) => pending.push(promise),
    });
    await Promise.all(pending);

    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/jpeg");
    assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), rawBytes);
  }
});

test("admin and valid share reads return private no-store without cf.image or Cache API", async () => {
  const cache = createMemoryCache();
  const shareToken = createShareToken();
  const rawBytes = new Uint8Array([1, 3, 5]);
  const bucket = createBucket([
    ["meta/priv.json", JSON.stringify(metaFixture("priv", { visibility: "private", width: 4000 }))],
    ["images/priv/priv.jpg", rawBytes],
    ["meta/unlist.json", JSON.stringify(metaFixture("unlist", {
      visibility: "unlisted",
      width: 4000,
      shareTokenHash: await hashShareToken(shareToken),
    }))],
    ["images/unlist/unlist.jpg", rawBytes],
  ]);
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("private/unlisted must not call cf.image");
  };

  const adminResponse = await onRequestGet({
    params: { id: "priv" },
    env,
    request: new Request("https://example.com/api/large/priv", {
      headers: { "x-admin-token": await createAdminToken(env) },
    }),
  });
  const shareResponse = await onRequestGet({
    params: { id: "unlist" },
    env,
    request: new Request(`https://example.com/api/large/unlist?share=${shareToken}`),
  });

  for (const response of [adminResponse, shareResponse]) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("cdn-cache-control"), null);
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), rawBytes);
  }
  assert.equal(fetchCalls, 0);
  assert.equal(cache.matchCalls, 0);
  assert.equal(cache.putCalls, 0);
});

test("different queries share the canonical large cache key and purgeImageCaches clears it", async () => {
  const cache = createMemoryCache();
  const rawBytes = new Uint8Array([2, 4, 6]);
  const bucket = createBucket([
    ["meta/pub.json", JSON.stringify(metaFixture("pub", { width: 1200 }))],
    ["images/pub/pub.jpg", rawBytes],
  ]);
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const pending = [];
  const first = await onRequestGet({
    params: { id: "pub" },
    env,
    request: new Request("https://example.com/api/large/pub?foo=1"),
    waitUntil: (promise) => pending.push(promise),
  });
  await Promise.all(pending);
  assert.equal(first.status, 200);
  assert.equal(bucket.reads.filter((key) => key === "images/pub/pub.jpg").length, 1);

  const second = await onRequestGet({
    params: { id: "pub" },
    env,
    request: new Request("https://example.com/api/large/pub?bar=2"),
  });
  assert.equal(second.status, 200);
  assert.deepEqual(new Uint8Array(await second.arrayBuffer()), rawBytes);
  assert.equal(bucket.reads.filter((key) => key === "images/pub/pub.jpg").length, 1);
  assert.deepEqual([...cache.entries.keys()], ["https://example.com/api/large/pub"]);

  await purgeImageCaches(new Request("https://example.com/api/images/pub"), "pub", { env });
  assert.equal(cache.entries.size, 0);
});
