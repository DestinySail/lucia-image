import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createAdminToken } from "./auth.js";
import { imageCacheKey, purgeImageCaches } from "./cache.js";
import { onRequestGet as getRaw } from "../api/raw/[id].js";
import { onRequestGet as getThumb } from "../api/thumb/[id].js";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const originalCaches = globalThis.caches;
const originalFetch = globalThis.fetch;

afterEach(() => {
  if (originalCaches === undefined) delete globalThis.caches;
  else globalThis.caches = originalCaches;
  globalThis.fetch = originalFetch;
});

/**
 * 内存 Cache API 替身：和真实 Cache API 一样按 Request URL **精确**匹配，并记录 put/match/delete 的 URL。
 * "键空间是否闭合"正是这些 URL 的取值问题，所以替身不做任何归一化。
 */
function createCacheStub() {
  const entries = new Map();
  const log = { match: [], put: [], delete: [] };
  globalThis.caches = {
    default: {
      async match(key) {
        log.match.push(key.url);
        const entry = entries.get(key.url);
        return entry ? entry.clone() : null;
      },
      async put(key, response) {
        log.put.push(key.url);
        entries.set(key.url, response.clone());
        return true;
      },
      async delete(key) {
        log.delete.push(key.url);
        return entries.delete(key.url);
      },
    },
  };
  return { entries, log };
}

function publicMeta(overrides = {}) {
  return {
    id: "img-1",
    name: "photo.jpg",
    imageKey: "images/img-1/photo.jpg",
    thumbnailKey: "thumbs/img-1/thumb.jpg",
    contentType: "image/jpeg",
    thumbnailContentType: "image/jpeg",
    visibility: "public",
    hidden: false,
    collectionIds: [],
    uploadedAt: "2026-07-21T00:00:00.000Z",
    ...overrides,
  };
}

/** 记录 R2 媒体读取次数：命中边缘缓存时不得回源。 */
function createBucket(meta) {
  const reads = { raw: 0, thumb: 0 };
  return {
    reads,
    async get(key) {
      if (key === `meta/${meta.id}.json`) return { json: async () => structuredClone(meta) };
      if (meta.imageKey && key === meta.imageKey) {
        reads.raw += 1;
        return { body: new Response(JPEG).body };
      }
      if (meta.thumbnailKey && key === meta.thumbnailKey) {
        reads.thumb += 1;
        return { body: new Response(JPEG).body };
      }
      return null;
    },
  };
}

/** 调用 handler 并等完 waitUntil 里的 put，否则测试会与真实边缘写入竞态。 */
async function call(handler, request, meta) {
  const pending = [];
  const bucket = createBucket(meta);
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };
  const response = await handler({
    params: { id: meta.id },
    env,
    request,
    waitUntil: (promise) => pending.push(promise),
  });
  await Promise.all(pending);
  return { response, bucket };
}

test("raw variants ?v=abc / random ?v= / no query share one cache key (C6)", async () => {
  const { log } = createCacheStub();
  const meta = publicMeta();
  const variants = [
    `https://example.com/api/raw/${meta.id}`,
    `https://example.com/api/raw/${meta.id}?v=abc`,
    `https://example.com/api/raw/${meta.id}?v=${crypto.randomUUID()}`,
    `https://example.com/api/raw/${meta.id}?foo=1&v=2`,
  ];

  const reads = [];
  for (const url of variants) {
    const { response, bucket } = await call(getRaw, new Request(url), meta);
    assert.equal(response.status, 200);
    reads.push(bucket.reads.raw);
  }

  const canonical = imageCacheKey(new Request(variants[2]), "raw", meta.id).url;
  assert.equal(canonical, "https://example.com/api/raw/img-1");
  assert.deepEqual(new Set(log.match), new Set([canonical]), "match 必须只查询一个键");
  assert.deepEqual(new Set(log.put), new Set([canonical]), "put 必须只写一个键");
  assert.deepEqual(reads, [1, 0, 0, 0], "首次回源后，其余 query 变体必须命中同一个条目（回退则每个变体各回源一次）");
});

test("thumb variants share one cache key, so anonymous callers cannot mint entries (C6)", async () => {
  const { log } = createCacheStub();
  const meta = publicMeta();
  const variants = [
    `https://example.com/api/thumb/${meta.id}?v=${crypto.randomUUID()}`,
    `https://example.com/api/thumb/${meta.id}`,
    `https://example.com/api/thumb/${meta.id}?v=${crypto.randomUUID()}&share=irrelevant`,
  ];

  const reads = [];
  for (const url of variants) {
    const { response, bucket } = await call(getThumb, new Request(url), meta);
    assert.equal(response.status, 200);
    reads.push(bucket.reads.thumb);
  }

  assert.deepEqual(new Set(log.match), new Set(["https://example.com/api/thumb/img-1"]));
  assert.deepEqual(new Set(log.put), new Set(["https://example.com/api/thumb/img-1"]));
  assert.deepEqual(reads, [1, 0, 0]);
});

test("the Image Resizing fallback also stores under the canonical thumb key (C6)", async () => {
  const { log } = createCacheStub();
  const meta = publicMeta({ thumbnailKey: null });
  const originCalls = [];
  globalThis.fetch = async (input) => {
    originCalls.push(String(input));
    return new Response(JPEG, { headers: { "content-type": "image/jpeg" } });
  };

  for (const version of ["aaa", crypto.randomUUID()]) {
    const { response } = await call(getThumb, new Request(`https://example.com/api/thumb/${meta.id}?v=${version}`), meta);
    assert.equal(response.status, 200);
  }

  assert.equal(originCalls.length, 1, "第二个 ?v= 变体必须命中缓存，不得再走 Image Resizing");
  assert.deepEqual(new Set(log.put), new Set(["https://example.com/api/thumb/img-1"]));
});

test("an entry written through a random ?v= is purgeable again (C6)", async () => {
  const stub = createCacheStub();
  const meta = publicMeta();
  const variantA = new Request(`https://example.com/api/thumb/${meta.id}?v=${crypto.randomUUID()}`);

  const first = await call(getThumb, variantA, meta);
  assert.equal(first.response.status, 200);
  assert.equal(stub.entries.size, 1);

  await purgeImageCaches(variantA, meta.id, { thumbnailVersion: "v-current" });
  assert.equal(stub.entries.size, 0, "purge 必须清掉规范化键 —— 任何 query 变体写入的条目都属于它");

  const variantB = new Request(`https://example.com/api/thumb/${meta.id}?v=${crypto.randomUUID()}`);
  const second = await call(getThumb, variantB, meta);
  assert.equal(second.bucket.reads.thumb, 1, "purge 之后必须回源，不能继续吐旧字节");
});

test("public media keeps browser caching but no longer claims cdn-cache-control (C7)", async () => {
  createCacheStub();
  const meta = publicMeta();

  const raw = await call(getRaw, new Request(`https://example.com/api/raw/${meta.id}`), meta);
  const thumb = await call(getThumb, new Request(`https://example.com/api/thumb/${meta.id}`), meta);

  for (const { response } of [raw, thumb]) {
    assert.equal(response.status, 200);
    assert.equal(
      response.headers.get("cdn-cache-control"),
      null,
      "线上媒体是 cf-cache-status: DYNAMIC（CDN 从未缓存），该头只会伪造 purge 不到的第二套缓存语义",
    );
    assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
  }
});

test("the public Image Resizing fallback also drops cdn-cache-control (C7)", async () => {
  createCacheStub();
  globalThis.fetch = async () => new Response(JPEG, { headers: { "content-type": "image/jpeg" } });
  const meta = publicMeta({ thumbnailKey: null });

  const { response } = await call(getThumb, new Request(`https://example.com/api/thumb/${meta.id}`), meta);

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cdn-cache-control"), null);
  assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
});

test("non-public media never touches the edge cache and stays private, no-store (C6 ACL)", async () => {
  globalThis.caches = {
    default: {
      match: async () => {
        throw new Error("non-public media must not read the edge cache");
      },
      put: async () => {
        throw new Error("non-public media must not write the edge cache");
      },
      delete: async () => true,
    },
  };
  const meta = publicMeta({ visibility: "private" });
  const token = await createAdminToken({ ADMIN_PASSWORD: "secret" });

  for (const [kind, handler] of [["raw", getRaw], ["thumb", getThumb]]) {
    const { response, bucket } = await call(
      handler,
      new Request(`https://example.com/api/${kind}/${meta.id}?v=abc`, { headers: { "x-admin-token": token } }),
      meta,
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("cdn-cache-control"), null);
    assert.equal(bucket.reads[kind], 1);
  }
});

test("anonymous private media 404s before any cache lookup (C6 ACL)", async () => {
  globalThis.caches = {
    default: {
      match: async () => {
        throw new Error("authorization must run before the cache lookup");
      },
      put: async () => {
        throw new Error("anonymous requests must not write the edge cache");
      },
      delete: async () => true,
    },
  };
  const meta = publicMeta({ visibility: "private" });

  const { response } = await call(getRaw, new Request(`https://example.com/api/raw/${meta.id}?v=${crypto.randomUUID()}`), meta);
  assert.equal(response.status, 404);
});
