import assert from "node:assert/strict";
import { test } from "node:test";
import { createAdminToken } from "./auth.js";
import { projectImage } from "./image-projection.js";
import { INDEX_KEY } from "./meta-index.js";
import { onRequestDelete, onRequestPatch } from "../api/images/[id].js";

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
    visibility: "private",
    hidden: false,
    uploadedAt: "2026-07-21T00:00:00.000Z",
    ...overrides,
  };
}

function createBucket({ seed = [], failIndexWrite = false } = {}) {
  const objects = new Map(seed);
  return {
    objects,
    async get(key) {
      if (!objects.has(key)) return null;
      const value = objects.get(key);
      if (value instanceof Uint8Array) return { body: new Response(value).body, json: async () => null };
      return { json: async () => (typeof value === "string" ? JSON.parse(value) : structuredClone(value)) };
    },
    async put(key, body) {
      if (key === INDEX_KEY && failIndexWrite) throw new Error("simulated index write failure");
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

async function adminHeaders(env) {
  return { "content-type": "application/json", "x-admin-token": await createAdminToken(env) };
}

async function patchRequest(env, body) {
  return new Request("https://example.com/api/images/img-1", {
    method: "PATCH",
    headers: await adminHeaders(env),
    body: JSON.stringify(body),
  });
}

async function deleteRequest(env) {
  return new Request("https://example.com/api/images/img-1", {
    method: "DELETE",
    headers: { "x-admin-token": await createAdminToken(env) },
  });
}

test("DELETE invalidates the index when the index write fails (B-6)", async () => {
  const meta = metaFixture("img-1");
  const bucket = createBucket({
    seed: [
      ["meta/img-1.json", JSON.stringify(meta)],
      ["images/img-1/img-1.jpg", new Uint8Array([1])],
      ["thumbs/img-1/img-1.jpg", new Uint8Array([2])],
      [INDEX_KEY, JSON.stringify([projectImage(meta), projectImage(metaFixture("img-2"))])],
    ],
    failIndexWrite: true,
  });
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  await assert.rejects(async () => onRequestDelete({ request: await deleteRequest(env), params: { id: "img-1" }, env }), {
    message: "simulated index write failure",
  });
  assert.equal(
    bucket.objects.has(INDEX_KEY),
    false,
    "a failed index write must invalidate the index instead of leaving a ghost entry",
  );
});

test("DELETE removes the entry from the index on success (B-6)", async () => {
  const meta = metaFixture("img-1");
  const bucket = createBucket({
    seed: [
      ["meta/img-1.json", JSON.stringify(meta)],
      ["images/img-1/img-1.jpg", new Uint8Array([1])],
      ["thumbs/img-1/img-1.jpg", new Uint8Array([2])],
      [INDEX_KEY, JSON.stringify([projectImage(meta), projectImage(metaFixture("img-2"))])],
    ],
  });
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const response = await onRequestDelete({ request: await deleteRequest(env), params: { id: "img-1" }, env });

  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(bucket.objects.get(INDEX_KEY)).map((item) => item.id), ["img-2"]);
});

test("PATCH invalidates the index when the image is missing from it (B-7)", async () => {
  const ghost = metaFixture("img-1");
  const bucket = createBucket({
    seed: [
      ["meta/img-1.json", JSON.stringify(ghost)],
      [INDEX_KEY, JSON.stringify([projectImage(metaFixture("img-2"))])],
    ],
  });
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const response = await onRequestPatch({
    request: await patchRequest(env, { hidden: true }),
    params: { id: "img-1" },
    env,
  });

  assert.equal(response.status, 200);
  assert.equal(
    bucket.objects.has(INDEX_KEY),
    false,
    "an index that drifted must be invalidated so the next list rebuilds it",
  );
  assert.equal(JSON.parse(bucket.objects.get("meta/img-1.json")).hidden, true, "metadata still gets written");
});

test("PATCH keeps and rewrites the index when the entry exists (B-7)", async () => {
  const meta = metaFixture("img-1");
  const bucket = createBucket({
    seed: [
      ["meta/img-1.json", JSON.stringify(meta)],
      [INDEX_KEY, JSON.stringify([projectImage(meta), projectImage(metaFixture("img-2"))])],
    ],
  });
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const response = await onRequestPatch({
    request: await patchRequest(env, { hidden: true }),
    params: { id: "img-1" },
    env,
  });

  assert.equal(response.status, 200);
  const index = JSON.parse(bucket.objects.get(INDEX_KEY));
  assert.equal(index.length, 2, "the index must not be dropped when it is healthy");
  assert.equal(index.find((item) => item.id === "img-1").hidden, true);
});
