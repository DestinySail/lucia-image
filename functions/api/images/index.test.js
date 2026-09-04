import assert from "node:assert/strict";
import { test } from "node:test";
import { createAdminToken } from "../../_shared/auth.js";
import { INDEX_KEY } from "../../_shared/meta-index.js";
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
    .filter(([key]) => key.startsWith("meta/") && key !== INDEX_KEY)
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
  assert.equal([...bucket.objects.keys()].filter((key) => key.startsWith("meta/") && key !== INDEX_KEY).length, 2);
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
