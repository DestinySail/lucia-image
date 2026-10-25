import assert from "node:assert/strict";
import { test } from "node:test";
import { createAdminToken } from "../../_shared/auth.js";
import { INDEX_KEY, INDEX_STAMP_KEY } from "../../_shared/meta-index.js";
import { onRequestGet, onRequestPost } from "./index.js";

const jpeg = (marker = 0) => new Uint8Array([0xff, 0xd8, 0xff, marker]);

function createBucket({ failMarker } = {}) {
  const objects = new Map([[INDEX_KEY, JSON.stringify([])]]);
  let indexWrites = 0;

  return {
    objects,
    get indexWrites() {
      return indexWrites;
    },
    async put(key, body) {
      let value = body;
      if (body instanceof ReadableStream) value = new Uint8Array(await new Response(body).arrayBuffer());
      if (key.startsWith("images/") && value instanceof Uint8Array && value[3] === failMarker) {
        throw new Error("simulated media failure");
      }
      if (key === INDEX_KEY) indexWrites += 1;
      objects.set(key, value);
    },
    async get(key) {
      if (!objects.has(key)) return null;
      const value = objects.get(key);
      return {
        json: async () => JSON.parse(String(value)),
      };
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

async function adminRequest(env, form) {
  const token = await createAdminToken(env);
  return new Request("https://example.com/api/images", {
    method: "POST",
    headers: { "x-admin-token": token },
    body: form,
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

test("batch upload preserves filenames and commits the album index once", async () => {
  const bucket = createBucket();
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };
  const response = await onRequestPost({
    request: await adminRequest(env, batchForm(["one.jpg", "two.jpg", "three.jpg"])),
    env,
  });
  const data = await response.json();

  assert.equal(response.status, 201);
  assert.deepEqual(data.images.map((item) => item.image.name), ["one.jpg", "two.jpg", "three.jpg"]);
  assert.deepEqual(data.errors, []);
  assert.equal(bucket.indexWrites, 1);

  const index = JSON.parse(bucket.objects.get(INDEX_KEY));
  assert.equal(index.length, 3);
  assert.ok(index.every((item) => item.visibility === "private" && item.collectionIds.length === 0));
  const metaValues = [...bucket.objects.entries()]
    .filter(([key]) => key.startsWith("meta/") && key !== INDEX_KEY && key !== INDEX_STAMP_KEY)
    .map(([, value]) => JSON.parse(value));
  assert.deepEqual(metaValues.map((meta) => meta.name).sort(), ["one.jpg", "three.jpg", "two.jpg"]);
  assert.ok(metaValues.every((meta) => !meta.imageKey.endsWith(`/${meta.name}`)));

  const listResponse = await onRequestGet({
    request: new Request("https://example.com/api/images", {
      headers: { "x-admin-token": await createAdminToken(env) },
    }),
    env,
  });
  assert.equal((await listResponse.json()).images.length, 3);
});

test("batch upload keeps successful siblings and cleans only the failed item", async () => {
  const bucket = createBucket({ failMarker: 1 });
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };
  const response = await onRequestPost({
    request: await adminRequest(env, batchForm(["one.jpg", "broken.jpg", "three.jpg"])),
    env,
  });
  const data = await response.json();

  assert.equal(response.status, 201);
  assert.deepEqual(data.images.map((item) => item.clientId), ["client-0", "client-2"]);
  assert.deepEqual(data.errors, [{ clientId: "client-1", error: "Upload failed" }]);
  assert.equal(bucket.indexWrites, 1);
  assert.equal([...bucket.objects.keys()].filter((key) => key.startsWith("images/")).length, 2);
  assert.equal([...bucket.objects.keys()].filter((key) => key.startsWith("thumbs/")).length, 2);
  assert.equal(
    [...bucket.objects.keys()].filter((key) => key.startsWith("meta/") && key !== INDEX_KEY && key !== INDEX_STAMP_KEY)
      .length,
    2,
  );
  assert.equal(JSON.parse(bucket.objects.get(INDEX_KEY)).length, 2);
});

test("legacy single-image upload keeps its response shape", async () => {
  const bucket = createBucket();
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };
  const form = new FormData();
  form.set("image", new File([jpeg()], "legacy.jpg", { type: "image/jpeg" }));
  const response = await onRequestPost({ request: await adminRequest(env, form), env });
  const data = await response.json();

  assert.equal(response.status, 201);
  assert.equal(data.image.name, "legacy.jpg");
  assert.equal(data.images, undefined);
  assert.equal(bucket.indexWrites, 1);
});

function publicIndexFixture(count) {
  return Array.from({ length: count }, (_, index) => ({
    id: `image-${index}`,
    name: `photo-${index}.jpg`,
    uploadedAt: `2026-07-2${index}T00:00:00.000Z`,
    tags: [],
    collectionIds: [],
    visibility: "public",
    hidden: false,
  }));
}

function seededBucket(items) {
  const bucket = createBucket();
  bucket.objects.set(INDEX_KEY, JSON.stringify(items));
  return bucket;
}

test("a non-numeric limit falls back to the default page size instead of an empty page (B-13)", async () => {
  const bucket = seededBucket(publicIndexFixture(3));
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const response = await onRequestGet({
    request: new Request("https://example.com/api/images?limit=abc"),
    env,
  });
  const data = await response.json();

  assert.equal(response.status, 200);
  assert.equal(data.images.length, 3, "NaN limit used to slice(0, NaN) and return an empty page");
  assert.equal(data.hasMore, false);
  assert.equal(data.total, 3);
});

test("an unknown cursor is rejected instead of silently restarting at page 1 (B-15)", async () => {
  const bucket = seededBucket(publicIndexFixture(3));
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const response = await onRequestGet({
    request: new Request("https://example.com/api/images?limit=2&cursor=00000000-0000-0000-0000-000000000000"),
    env,
  });

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "Invalid cursor" });
});

test("a valid cursor continues with the next image (B-15)", async () => {
  const items = publicIndexFixture(3);
  const bucket = seededBucket(items);
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const response = await onRequestGet({
    request: new Request(`https://example.com/api/images?limit=2&cursor=${items[1].id}`),
    env,
  });
  const data = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(data.images.map((item) => item.id), [items[2].id]);
  assert.equal(data.hasMore, false);
});

test("search tolerates non-string tag entries in a legacy index (B-14)", async () => {
  const bucket = seededBucket([{
    id: "image-0",
    name: "photo.jpg",
    uploadedAt: "2026-07-21T00:00:00.000Z",
    tags: [42, "风景"],
    collectionIds: [],
    visibility: "public",
    hidden: false,
  }]);
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const response = await onRequestGet({
    request: new Request(`https://example.com/api/images?search=${encodeURIComponent("风景")}`),
    env,
  });
  const data = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(data.images.map((item) => item.id), ["image-0"]);
});

test("search survives index entries without a name (B-14)", async () => {
  // 历史 meta 缺 name：重建路径投影出 name: ""，搜索既不能抛 TypeError，也不能把非法索引留在 R2。
  const bucket = createBucket();
  bucket.objects.delete(INDEX_KEY);
  bucket.objects.set("meta/legacy.json", JSON.stringify({
    id: "legacy",
    tags: [],
    collectionIds: [],
    visibility: "public",
    hidden: false,
  }));
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const response = await onRequestGet({
    request: new Request("https://example.com/api/images?search=photo"),
    env,
  });
  const data = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(data.images, []);
  assert.equal(data.total, 0, "a nameless legacy entry simply does not match the search term");
  // 重建写回的索引必须能通过 isImageIndex，否则每次 list 都会重建（无限重建）。
  const stored = JSON.parse(String(bucket.objects.get(INDEX_KEY)));
  assert.equal(stored[0].name, "");
  assert.equal(typeof stored[0].uploadedAt, "string");
});
