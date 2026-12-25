import assert from "node:assert/strict";
import { test } from "node:test";
import { createAdminToken } from "./auth.js";
import { arrayBufferToBase64 } from "./tags.js";
import { onRequestPost } from "../api/tags/backfill.js";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const META_KEY = "meta/img-1.json";

function metaFixture(overrides = {}) {
  return {
    id: "img-1",
    name: "photo.jpg",
    imageKey: "images/img-1/photo.jpg",
    thumbnailKey: "thumbs/img-1/img-1.jpg",
    contentType: "image/jpeg",
    thumbnailContentType: "image/jpeg",
    tags: [],
    collectionIds: [],
    visibility: "public",
    hidden: false,
    uploadedAt: "2026-07-21T00:00:00.000Z",
    ...overrides,
  };
}

function createBucket(seed = []) {
  const objects = new Map(seed);
  return {
    objects,
    async get(key) {
      if (!objects.has(key)) return null;
      const value = objects.get(key);
      if (value instanceof Uint8Array) return { body: new Response(value).body, json: async () => null };
      const json = typeof value === "string" ? JSON.parse(value) : structuredClone(value);
      return { body: new Response(JSON.stringify(json)).body, json: async () => json };
    },
    async put(key, body) {
      objects.set(key, typeof body === "string" ? body : new Uint8Array(await new Response(body).arrayBuffer()));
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

function storedMeta(bucket) {
  return JSON.parse(bucket.objects.get(META_KEY));
}

/** AI 替身：`duringTagging` 在"标签已生成、尚未写回"这段时间内执行，用来模拟管理员的并发修改。 */
function createAi(duringTagging) {
  return {
    run: async (_model, input) => {
      if (input?.prompt === "agree") return {};
      if (duringTagging) await duringTagging();
      return { response: { tags: ["风景", "天空"] } };
    },
  };
}

async function backfill(env) {
  const token = await createAdminToken(env);
  const response = await onRequestPost({
    request: new Request("https://example.com/api/tags/backfill", {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-token": token },
      body: JSON.stringify({ limit: 5 }),
    }),
    env,
  });
  return { response, data: await response.json() };
}

test("backfill writes only tags and keeps the rest of the latest metadata", async () => {
  const bucket = createBucket([
    [META_KEY, JSON.stringify(metaFixture({ visibility: "private", hidden: true }))],
    ["thumbs/img-1/img-1.jpg", JPEG],
  ]);
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket, AI: createAi() };

  const { response, data } = await backfill(env);
  const stored = storedMeta(bucket);

  assert.equal(response.status, 200);
  assert.equal(data.updated, 1);
  assert.deepEqual(stored.tags, ["风景", "天空"]);
  assert.equal(stored.visibility, "private");
  assert.equal(stored.hidden, true);
  assert.equal(stored.name, "photo.jpg");
});

test("backfill refuses to overwrite visibility changed while tags were generating (B-1)", async () => {
  const original = metaFixture();
  const bucket = createBucket([["meta/img-1.json", JSON.stringify(original)], ["thumbs/img-1/img-1.jpg", JPEG]]);
  const env = {
    ADMIN_PASSWORD: "secret",
    IMAGE_BUCKET: bucket,
    AI: createAi(async () => {
      // 管理员在补标签运行期间把图改成 private 并 rotate 了分享链接。
      const latest = metaFixture({ visibility: "private", shareTokenHash: "a".repeat(64) });
      bucket.objects.set(META_KEY, JSON.stringify(latest));
    }),
  };

  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(String(message));
  let result;
  try {
    result = await backfill(env);
  } finally {
    console.warn = originalWarn;
  }

  const stored = storedMeta(bucket);
  assert.equal(result.response.status, 200);
  assert.equal(result.data.updated, 0, "a drifted image must not be reported as tagged");
  assert.equal(result.data.skipped, 1);
  assert.equal(stored.visibility, "private", "backfill must never resurrect a privately scoped image");
  assert.equal(stored.shareTokenHash, "a".repeat(64), "backfill must never drop the rotated share token hash");
  assert.deepEqual(stored.tags, [], "the abandoned image keeps its previous metadata untouched");
  assert.ok(
    warnings.some((message) => message.includes("metadata changed")),
    "abandoning an image must be logged",
  );
});

test("backfill abandons images whose collection membership changed while tagging (B-1)", async () => {
  const bucket = createBucket([
    [META_KEY, JSON.stringify(metaFixture({ visibility: "public" }))],
    ["thumbs/img-1/img-1.jpg", JPEG],
  ]);
  const env = {
    ADMIN_PASSWORD: "secret",
    IMAGE_BUCKET: bucket,
    AI: createAi(async () => {
      // 管理员把图移入了一个 private 合集：可见性由合集接管。
      bucket.objects.set(META_KEY, JSON.stringify(metaFixture({ visibility: "private", collectionIds: ["collection-1"] })));
    }),
  };

  const { data } = await backfill(env);
  const stored = storedMeta(bucket);

  assert.equal(data.updated, 0);
  assert.equal(data.skipped, 1);
  assert.equal(stored.visibility, "private");
  assert.deepEqual(stored.collectionIds, ["collection-1"]);
  assert.deepEqual(stored.tags, []);
});

test("backfill still writes tags when only presentation fields changed while tagging (B-1)", async () => {
  const bucket = createBucket([
    [META_KEY, JSON.stringify(metaFixture({ visibility: "private" }))],
    ["thumbs/img-1/img-1.jpg", JPEG],
  ]);
  const env = {
    ADMIN_PASSWORD: "secret",
    IMAGE_BUCKET: bucket,
    AI: createAi(async () => {
      // 改名 / 改尺寸等展示字段不属于 ACL，不该阻止补标签。
      bucket.objects.set(META_KEY, JSON.stringify(metaFixture({ visibility: "private", name: "renamed.jpg", size: 4096 })));
    }),
  };

  const { data } = await backfill(env);
  const stored = storedMeta(bucket);

  assert.equal(data.updated, 1);
  assert.deepEqual(stored.tags, ["风景", "天空"]);
  assert.equal(stored.name, "renamed.jpg", "the latest non-ACL fields must be preserved");
  assert.equal(stored.size, 4096);
  assert.equal(stored.visibility, "private");
});

test("backfill skips an image that another writer already tagged while tagging (B-1)", async () => {
  const bucket = createBucket([
    [META_KEY, JSON.stringify(metaFixture({ visibility: "private" }))],
    ["thumbs/img-1/img-1.jpg", JPEG],
  ]);
  const env = {
    ADMIN_PASSWORD: "secret",
    IMAGE_BUCKET: bucket,
    AI: createAi(async () => {
      bucket.objects.set(META_KEY, JSON.stringify(metaFixture({ visibility: "private", tags: ["手工标签"] })));
    }),
  };

  const { data } = await backfill(env);
  const stored = storedMeta(bucket);

  assert.equal(data.updated, 0);
  assert.equal(data.skipped, 1);
  assert.deepEqual(stored.tags, ["手工标签"], "AI tags must not clobber tags written concurrently");
});

test("backfill skips oversized originals without thumbnail via reported size and byteLength (B-30)", async () => {
  const oversized = new Uint8Array(2 * 1024 * 1024 + 1);
  oversized.set([0xff, 0xd8, 0xff, 0xd9], 0);
  let aiCalls = 0;
  const ai = {
    run: async (_model, input) => {
      if (input?.prompt === "agree") return {};
      aiCalls += 1;
      return { response: { tags: ["不应该生成"] } };
    },
  };

  const sizeReportedBucket = createBucket([
    [META_KEY, JSON.stringify(metaFixture({ thumbnailKey: null, thumbnailContentType: null, size: 3 * 1024 * 1024 }))],
  ]);
  sizeReportedBucket.get = async (key) => {
    if (key === META_KEY) {
      const value = sizeReportedBucket.objects.get(key);
      return { body: new Response(value).body, json: async () => JSON.parse(value) };
    }
    if (key === "images/img-1/photo.jpg") {
      return {
        size: 3 * 1024 * 1024,
        get body() {
          throw new Error("reported oversized image body should not be read");
        },
      };
    }
    return null;
  };

  const byteLengthBucket = createBucket([
    [META_KEY, JSON.stringify(metaFixture({ thumbnailKey: null, thumbnailContentType: null }))],
    ["images/img-1/photo.jpg", oversized],
  ]);

  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(String(message));
  let reportedResult;
  let byteLengthResult;
  try {
    reportedResult = await backfill({ ADMIN_PASSWORD: "secret", IMAGE_BUCKET: sizeReportedBucket, AI: ai });
    byteLengthResult = await backfill({ ADMIN_PASSWORD: "secret", IMAGE_BUCKET: byteLengthBucket, AI: ai });
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(reportedResult.data.skipped, 1);
  assert.equal(reportedResult.data.updated, 0);
  assert.equal(byteLengthResult.data.skipped, 1);
  assert.equal(byteLengthResult.data.updated, 0);
  assert.equal(aiCalls, 0);
  const parsedWarnings = warnings.map((line) => JSON.parse(line)).filter((entry) => entry.event === "backfill_oversized_skipped");
  assert.equal(parsedWarnings.length, 2);
  assert.equal(parsedWarnings[0].bytes, 3 * 1024 * 1024);
  assert.equal(parsedWarnings[1].bytes, oversized.byteLength);
});

test("arrayBufferToBase64 encodes buffers larger than 64KB identically to Buffer (B-30)", () => {
  const bytes = new Uint8Array(100 * 1024);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = i % 256;

  assert.equal(arrayBufferToBase64(bytes.buffer), Buffer.from(bytes).toString("base64"));
});
