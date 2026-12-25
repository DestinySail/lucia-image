import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createShareToken, hashShareToken } from "./access.js";
import { createAdminToken } from "./auth.js";
import { onRequestGet } from "../api/thumb/[id].js";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const originalCaches = globalThis.caches;
const originalFetch = globalThis.fetch;

afterEach(() => {
  if (originalCaches === undefined) delete globalThis.caches;
  else globalThis.caches = originalCaches;
  globalThis.fetch = originalFetch;
});

function thumbnaillessMeta(overrides = {}) {
  return {
    id: "img-1",
    name: "photo.jpg",
    imageKey: "images/img-1/photo.jpg",
    thumbnailKey: null,
    contentType: "image/jpeg",
    visibility: "private",
    hidden: false,
    collectionIds: [],
    uploadedAt: "2026-07-21T00:00:00.000Z",
    ...overrides,
  };
}

function createBucket(meta) {
  return {
    async get(key) {
      if (key === `meta/${meta.id}.json`) return { json: async () => structuredClone(meta) };
      if (key === meta.imageKey) return { body: new Response(JPEG).body };
      return null;
    },
  };
}

/** 记录内部回源请求，并返回一张"已缩放"的 JPEG。 */
function stubFetch() {
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    calls.push({ url: input instanceof URL ? input.href : String(input), init });
    return new Response(JPEG, { headers: { "content-type": "image/jpeg" } });
  };
  return calls;
}

function forwardedHeaders(init) {
  if (!init.headers) return new Headers();
  return init.headers instanceof Headers ? init.headers : new Headers(init.headers);
}

test("thumb fallback keeps the share token and forwards only x-admin-token (B-4)", async () => {
  const shareToken = createShareToken();
  const meta = thumbnaillessMeta({ visibility: "unlisted", shareTokenHash: await hashShareToken(shareToken) });
  const bucket = createBucket(meta);
  const calls = stubFetch();

  const response = await onRequestGet({
    params: { id: meta.id },
    env: { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket },
    request: new Request(`https://example.com/api/thumb/${meta.id}?share=${shareToken}`, {
      headers: {
        "x-admin-token": "client-supplied-token",
        "cf-connecting-ip": "203.0.113.9",
        accept: "image/jpeg",
      },
    }),
  });

  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);

  const originUrl = new URL(calls[0].url);
  assert.equal(originUrl.pathname, `/api/raw/${meta.id}`);
  assert.equal(originUrl.searchParams.get("share"), shareToken, "the raw fallback must carry ?share=");

  const headers = forwardedHeaders(calls[0].init);
  assert.equal(headers.get("x-admin-token"), "client-supplied-token");
  assert.equal(headers.get("cf-connecting-ip"), null, "client cf-* headers must not leak into the subrequest");
  assert.equal(headers.get("accept"), null, "client accept headers must not leak into the subrequest");
});

test("thumb fallback only asks the edge to cache public originals (B-5)", async () => {
  globalThis.caches = {
    default: {
      match: async () => null,
      put: async () => true,
      delete: async () => true,
    },
  };
  const meta = thumbnaillessMeta({ visibility: "public" });
  const calls = stubFetch();

  const response = await onRequestGet({
    params: { id: meta.id },
    env: { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: createBucket(meta) },
    request: new Request(`https://example.com/api/thumb/${meta.id}`),
  });

  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.cf?.cacheEverything, true);
  assert.equal(calls[0].init.cf?.cacheTtl, 31536000);
  assert.ok(calls[0].init.cf?.image, "public thumbnails keep Cloudflare Image Resizing");
  assert.equal(calls[0].init.cf?.image?.format, "webp");
  assert.ok(response.headers.get("cache-control")?.includes("immutable"));
});

test("thumb fallback never enters edge caching for a private image (B-5)", async () => {
  // 私有路径连 Cache API 都不能碰：cache key 没有身份维度，命中就会把私图发给匿名读者。
  globalThis.caches = {
    default: {
      match: async () => {
        throw new Error("private thumbnails must not read the edge cache");
      },
      put: async () => {
        throw new Error("private thumbnails must not write the edge cache");
      },
      delete: async () => true,
    },
  };
  const meta = thumbnaillessMeta({ visibility: "private" });
  const calls = stubFetch();
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: createBucket(meta) };

  const response = await onRequestGet({
    params: { id: meta.id },
    env,
    request: new Request(`https://example.com/api/thumb/${meta.id}`, {
      headers: { "x-admin-token": await createAdminToken(env) },
    }),
  });

  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.cf, undefined, "private fallbacks must not ask for cacheEverything/cacheTtl");
  assert.equal(response.headers.get("cache-control"), "private, no-store");
});
