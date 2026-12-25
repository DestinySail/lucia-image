import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { imageCacheKey, purgeImageCaches, thumbnailCacheVersion } from "./cache.js";

const originalCaches = globalThis.caches;

afterEach(() => {
  if (originalCaches === undefined) delete globalThis.caches;
  else globalThis.caches = originalCaches;
});

test("thumbnailCacheVersion prefers thumbnailSize, then uploadedAt, then id", () => {
  assert.equal(thumbnailCacheVersion({ thumbnailSize: 12, uploadedAt: "t", id: "i" }), "12");
  assert.equal(thumbnailCacheVersion({ uploadedAt: "2020-01-01", id: "i" }), "2020-01-01");
  assert.equal(thumbnailCacheVersion({ id: "abc" }), "abc");
  assert.equal(thumbnailCacheVersion({}), "");
});

test("imageCacheKey drops every query so one image owns one entry per kind (C6)", () => {
  // 线上实测：对公开图请求随机 ?v=<guid> 返回 200 且是独立 URL —— 键空间不闭合。
  const variants = [
    "https://example.com/api/raw/img-1",
    "https://example.com/api/raw/img-1?v=abc",
    `https://example.com/api/raw/img-1?v=${crypto.randomUUID()}`,
    "https://example.com/api/raw/img-1?foo=1&v=2",
    "https://example.com/api/raw/img-1?share=deadbeef#fragment",
  ];

  for (const kind of ["raw", "thumb", "large"]) {
    const keys = variants.map((url) => imageCacheKey(new Request(url.replace("/raw/", `/${kind}/`)), kind, "img-1").url);
    assert.deepEqual(new Set(keys), new Set([`https://example.com/api/${kind}/img-1`]));
  }
});

test("purgeImageCaches deletes the canonical keys imageCacheKey produces (C6)", async () => {
  const deleted = [];
  globalThis.caches = {
    default: {
      delete: async (request) => {
        deleted.push(request.url);
        return true;
      },
    },
  };

  const request = new Request(`https://example.com/api/thumb/img-9?v=${crypto.randomUUID()}`);
  await purgeImageCaches(request, "img-9", { thumbnailVersion: "v7" });

  for (const kind of ["raw", "thumb", "large"]) {
    assert.ok(
      deleted.includes(imageCacheKey(request, kind, "img-9").url),
      `purge must delete the ${kind} entry the handlers read and write`,
    );
  }
});

test("purgeImageCaches deletes raw, thumb, large, and versioned thumb URLs", async () => {
  const deleted = [];
  globalThis.caches = {
    default: {
      delete: async (request) => {
        deleted.push(request.url);
        return true;
      },
    },
  };

  await purgeImageCaches(
    new Request("https://example.com/api/images/x"),
    "img-1",
    { thumbnailVersion: "v99" },
  );

  assert.deepEqual(deleted.sort(), [
    "https://example.com/api/raw/img-1",
    "https://example.com/api/thumb/img-1",
    "https://example.com/api/large/img-1",
    "https://example.com/api/thumb/img-1?v=v99",
  ].sort());
});

test("purgeImageCaches skips versioned thumb when no version is provided", async () => {
  const deleted = [];
  globalThis.caches = {
    default: {
      delete: async (request) => {
        deleted.push(request.url);
        return true;
      },
    },
  };

  await purgeImageCaches(new Request("https://example.com/"), "img-2", {});

  assert.deepEqual(deleted.sort(), [
    "https://example.com/api/raw/img-2",
    "https://example.com/api/thumb/img-2",
    "https://example.com/api/large/img-2",
  ].sort());
});

test("purgeImageCaches no-ops when Cache API is unavailable", async () => {
  delete globalThis.caches;
  await purgeImageCaches(new Request("https://example.com/"), "img-3", { thumbnailVersion: "1" });
});
