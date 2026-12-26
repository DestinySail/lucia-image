import assert from "node:assert/strict";
import { test } from "node:test";
import { createAdminToken } from "./_shared/auth.js";
import { INDEX_KEY, INDEX_STAMP_KEY } from "./_shared/meta-index.js";
import worker from "./worker.js";

const DEFAULT_HTML = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8">
    <meta property="og:title" content="Lucia Image">
    <meta property="og:description" content="个人免费图床 · AI 智能标签 · 瀑布流浏览">
    <meta property="og:url" content="https://example.com">
    <title>Lucia Image</title>
  </head>
  <body><div id="app"></div></body>
</html>`;

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

function createBucket(seed = []) {
  const objects = new Map(seed);
  return {
    objects,
    async get(key) {
      if (!objects.has(key)) return null;
      const value = objects.get(key);
      if (value instanceof Uint8Array) {
        return {
          body: new Response(value).body,
          size: value.byteLength,
          arrayBuffer: async () => value.slice().buffer,
        };
      }
      const text = typeof value === "string" ? value : JSON.stringify(value);
      return {
        body: new Response(text).body,
        size: text.length,
        json: async () => JSON.parse(text),
        text: async () => text,
      };
    },
    async head(key) {
      return objects.has(key) ? { key } : null;
    },
    async put(key, body) {
      if (body instanceof ArrayBuffer) {
        objects.set(key, new Uint8Array(body));
      } else if (body instanceof Uint8Array) {
        objects.set(key, body.slice());
      } else if (body && typeof body.getReader === "function") {
        objects.set(key, new Uint8Array(await new Response(body).arrayBuffer()));
      } else {
        objects.set(key, typeof body === "string" ? body : JSON.stringify(body));
      }
    },
    async delete(key) {
      objects.delete(key);
    },
    async list({ prefix = "" } = {}) {
      return {
        objects: [...objects.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })),
        truncated: false,
      };
    },
  };
}

function createAssets() {
  /** @type {Request[]} */
  const calls = [];
  return {
    calls,
    async fetch(request) {
      calls.push(request);
      return new Response(DEFAULT_HTML, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "x-assets-path": new URL(request.url).pathname,
        },
      });
    },
  };
}

function createCtx() {
  const promises = [];
  const ctx = {
    promises,
    waitUntil(promise) {
      // Ensure `this` binding is preserved when worker wraps `ctx.waitUntil`.
      assert.equal(this, ctx);
      promises.push(promise);
    },
  };
  return ctx;
}

function metaFixture(id, overrides = {}) {
  return {
    id,
    name: `${id}.png`,
    imageKey: `images/${id}/${id}.png`,
    thumbnailKey: `thumbs/${id}/${id}.jpg`,
    contentType: "image/png",
    thumbnailContentType: "image/jpeg",
    size: PNG_BYTES.byteLength,
    thumbnailSize: JPEG_BYTES.byteLength,
    width: 800,
    height: 600,
    tags: ["风景"],
    collectionIds: [],
    visibility: "public",
    hidden: false,
    uploadedAt: "2026-07-21T00:00:00.000Z",
    ...overrides,
  };
}

test("dispatches static routes and normalizes trailing slashes", async () => {
  const meta = metaFixture("img-1");
  const bucket = createBucket([
    [INDEX_KEY, JSON.stringify([meta])],
    [INDEX_STAMP_KEY, JSON.stringify({ count: 1, builtAt: "2026-07-21T00:00:00.000Z" })],
    ["meta/img-1.json", meta],
  ]);
  const assets = createAssets();
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket, ASSETS: assets };
  const token = await createAdminToken(env);
  const ctx = createCtx();

  const healthResp = await worker.fetch(
    new Request("https://example.com/api/health", { headers: { "x-admin-token": token } }),
    env,
    ctx,
  );
  assert.equal(healthResp.status, 200);
  assert.equal((await healthResp.json()).ok, true);

  const trailingSlashResp = await worker.fetch(
    new Request("https://example.com/api/health/", { headers: { "x-admin-token": token } }),
    env,
    ctx,
  );
  assert.equal(trailingSlashResp.status, 200);
  assert.equal((await trailingSlashResp.json()).ok, true);

  const authResp = await worker.fetch(new Request("https://example.com/api/auth"), env, ctx);
  assert.equal(authResp.status, 200);
  assert.deepEqual(await authResp.json(), { authenticated: false });

  const collectionsResp = await worker.fetch(new Request("https://example.com/api/collections"), env, ctx);
  assert.equal(collectionsResp.status, 401);

  const backfillResp = await worker.fetch(
    new Request("https://example.com/api/tags/backfill", { method: "POST" }),
    env,
    ctx,
  );
  assert.equal(backfillResp.status, 401);

  assert.equal(assets.calls.length, 0);
});

test("handles HEAD by reusing GET handler with empty body and preserved headers", async () => {
  const meta = metaFixture("img-1");
  const bucket = createBucket([
    [INDEX_KEY, JSON.stringify([meta])],
    ["meta/img-1.json", meta],
  ]);
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket, ASSETS: createAssets() };
  const token = await createAdminToken(env);

  const response = await worker.fetch(
    new Request("https://example.com/api/health", {
      method: "HEAD",
      headers: { "x-admin-token": token },
    }),
    env,
    createCtx(),
  );

  assert.equal(response.status, 200);
  assert.equal(response.body, null);
  assert.equal(await response.text(), "");
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
});

test("returns 405 with Allow header for unsupported methods", async () => {
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: createBucket(), ASSETS: createAssets() };
  const ctx = createCtx();

  const healthPut = await worker.fetch(new Request("https://example.com/api/health", { method: "PUT" }), env, ctx);
  assert.equal(healthPut.status, 405);
  assert.equal(healthPut.headers.get("allow"), "GET, HEAD");
  assert.equal(healthPut.headers.get("content-type"), "application/json; charset=utf-8");
  assert.deepEqual(await healthPut.json(), { error: "Method Not Allowed" });

  const backfillGet = await worker.fetch(new Request("https://example.com/api/tags/backfill", { method: "GET" }), env, ctx);
  assert.equal(backfillGet.status, 405);
  assert.equal(backfillGet.headers.get("allow"), "POST");

  const imagePost = await worker.fetch(new Request("https://example.com/api/images/img-1", { method: "POST" }), env, ctx);
  assert.equal(imagePost.status, 405);
  assert.equal(imagePost.headers.get("allow"), "GET, HEAD, PATCH, DELETE");

  const pagePost = await worker.fetch(new Request("https://example.com/i/img-1", { method: "POST" }), env, ctx);
  assert.equal(pagePost.status, 405);
  assert.equal(pagePost.headers.get("allow"), "GET, HEAD");
});

test("matches dynamic routes and decodes URL-encoded :id segments", async () => {
  const spacedMeta = metaFixture("img 1", { name: "日落 1.png" });
  const pageMeta = metaFixture("img-1", { name: "山海.png" });
  const bucket = createBucket([
    ["meta/img 1.json", spacedMeta],
    [spacedMeta.imageKey, PNG_BYTES],
    [spacedMeta.thumbnailKey, JPEG_BYTES],
    ["meta/img-1.json", pageMeta],
  ]);
  const env = { IMAGE_BUCKET: bucket, ASSETS: createAssets() };
  const ctx = createCtx();

  const detailResp = await worker.fetch(new Request("https://example.com/api/images/img%201"), env, ctx);
  assert.equal(detailResp.status, 200);
  const detailData = await detailResp.json();
  assert.equal(detailData.image.id, "img 1");

  const rawResp = await worker.fetch(new Request("https://example.com/api/raw/img%201"), env, ctx);
  assert.equal(rawResp.status, 200);
  assert.equal(rawResp.headers.get("content-type"), "image/png");
  assert.deepEqual(new Uint8Array(await rawResp.arrayBuffer()), PNG_BYTES);

  const largeResp = await worker.fetch(new Request("https://example.com/api/large/img%201"), env, ctx);
  assert.equal(largeResp.status, 200);
  assert.equal(largeResp.headers.get("content-type"), "image/png");

  const thumbResp = await worker.fetch(new Request("https://example.com/api/thumb/img%201"), env, ctx);
  assert.equal(thumbResp.status, 200);
  assert.equal(thumbResp.headers.get("content-type"), "image/jpeg");
  assert.deepEqual(new Uint8Array(await thumbResp.arrayBuffer()), JPEG_BYTES);

  const pageResp = await worker.fetch(new Request("https://example.com/i/img-1"), env, ctx);
  assert.equal(pageResp.status, 200);
  assert.match(await pageResp.text(), /<title>山海\.png - Lucia Image<\/title>/);
});

test("returns 400 JSON for malformed percent-encoding in dynamic :id", async () => {
  const assets = createAssets();
  const env = { IMAGE_BUCKET: createBucket(), ASSETS: assets };
  const ctx = createCtx();

  for (const url of [
    "https://example.com/api/images/%E0%A4%A",
    "https://example.com/i/%E0%A4%A",
  ]) {
    const response = await worker.fetch(new Request(url), env, ctx);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
    const body = await response.json();
    assert.equal(typeof body.error, "string");
  }

  assert.equal(assets.calls.length, 0);
});

test("returns 404 JSON for unknown /api paths without falling back to ASSETS", async () => {
  const assets = createAssets();
  const env = { IMAGE_BUCKET: createBucket(), ASSETS: assets };
  const ctx = createCtx();

  for (const url of [
    "https://example.com/api",
    "https://example.com/api/",
    "https://example.com/api/unknown",
    "https://example.com/api/images/a/b",
  ]) {
    const response = await worker.fetch(new Request(url), env, ctx);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
    assert.deepEqual(await response.json(), { error: "Not Found" });
  }

  assert.equal(assets.calls.length, 0);
});

test("delegates multi-segment /i paths and SPA routes to env.ASSETS.fetch", async () => {
  const assets = createAssets();
  const env = { IMAGE_BUCKET: createBucket(), ASSETS: assets };
  const ctx = createCtx();

  for (const path of ["/", "/admin", "/i/a/b"]) {
    const request = new Request(`https://example.com${path}`);
    const response = await worker.fetch(request, env, ctx);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-assets-path"), path);
    assert.equal(assets.calls.at(-1), request);
  }

  assert.equal(assets.calls.length, 3);
});

test("forwards waitUntil from POST /api/images to ctx.waitUntil", async () => {
  const bucket = createBucket([[INDEX_KEY, JSON.stringify([])]]);
  let aiCalls = 0;
  const env = {
    ADMIN_PASSWORD: "secret",
    IMAGE_BUCKET: bucket,
    ASSETS: createAssets(),
    AI: {
      async run(_model, payload) {
        if (payload?.prompt === "agree") return { ok: true };
        aiCalls += 1;
        return { response: { tags: ["日落", "海边"] } };
      },
    },
  };
  const token = await createAdminToken(env);
  const ctx = createCtx();

  const form = new FormData();
  form.set("image", new File([PNG_BYTES], "sunset.png", { type: "image/png" }));
  form.set("thumbnail", new File([JPEG_BYTES], "sunset.jpg", { type: "image/jpeg" }));
  form.set("width", "800");
  form.set("height", "600");

  const response = await worker.fetch(
    new Request("https://example.com/api/images", {
      method: "POST",
      headers: { "x-admin-token": token },
      body: form,
    }),
    env,
    ctx,
  );

  assert.equal(response.status, 201);
  const data = await response.json();
  assert.equal(ctx.promises.length, 1, "background tagging work must be scheduled via ctx.waitUntil");

  await Promise.all(ctx.promises);
  assert.equal(aiCalls, 1);

  const savedMeta = await (await bucket.get(`meta/${data.image.id}.json`)).json();
  assert.deepEqual(savedMeta.tags, ["日落", "海边"]);
});
