import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { purgeImageCaches, thumbnailCacheVersion } from "./cache.js";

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

test("purgeImageCaches deletes raw, thumb, and versioned thumb URLs", async () => {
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
  ].sort());
});

test("purgeImageCaches no-ops when Cache API is unavailable", async () => {
  delete globalThis.caches;
  await purgeImageCaches(new Request("https://example.com/"), "img-3", { thumbnailVersion: "1" });
});
