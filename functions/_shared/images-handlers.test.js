import assert from "node:assert/strict";
import { test } from "node:test";
import { createShareToken, hashShareToken } from "./access.js";
import { createAdminToken } from "./auth.js";
import { projectImage } from "./image-projection.js";
import { INDEX_KEY, patchIndexItem } from "./meta-index.js";
import { onRequestDelete, onRequestGet, onRequestPatch } from "../api/images/[id].js";
import { onRequestPost as uploadImage } from "../api/images/index.js";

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

test("PATCH rejects sharing and assigning collections in the same request (B-16)", async () => {
  const meta = metaFixture("img-1");
  const bucket = createBucket({
    seed: [
      ["meta/img-1.json", JSON.stringify(meta)],
      ["collections/_index.json", JSON.stringify([{ id: "col-pub", name: "公开", visibility: "public" }])],
      [INDEX_KEY, JSON.stringify([projectImage(meta)])],
    ],
  });
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const response = await onRequestPatch({
    request: await patchRequest(env, { collectionIds: ["col-pub"], share: "rotate" }),
    params: { id: "img-1" },
    env,
  });

  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "Remove image from collections before sharing" });
  assert.deepEqual(JSON.parse(bucket.objects.get("meta/img-1.json")).collectionIds, []);
  assert.equal(JSON.parse(bucket.objects.get("meta/img-1.json")).shareTokenHash, undefined);
});

test("PATCH rejects unlisted visibility without shareTokenHash unless share rotate is requested (B-17)", async () => {
  const meta = metaFixture("img-1", { visibility: "private" });
  const bucket = createBucket({
    seed: [
      ["meta/img-1.json", JSON.stringify(meta)],
      [INDEX_KEY, JSON.stringify([projectImage(meta)])],
    ],
  });
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const response = await onRequestPatch({
    request: await patchRequest(env, { visibility: "unlisted" }),
    params: { id: "img-1" },
    env,
  });

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "Use share rotate to enable unlisted visibility" });
  assert.equal(JSON.parse(bucket.objects.get("meta/img-1.json")).visibility, "private");
});

test("GET with share token appends share query to largeUrl", async () => {
  const shareToken = createShareToken();
  const meta = metaFixture("img-1", {
    visibility: "unlisted",
    shareTokenHash: await hashShareToken(shareToken),
  });
  const bucket = createBucket({
    seed: [["meta/img-1.json", JSON.stringify(meta)]],
  });
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const response = await onRequestGet({
    request: new Request(`https://example.com/api/images/img-1?share=${shareToken}`),
    params: { id: "img-1" },
    env,
  });
  const data = await response.json();

  assert.equal(response.status, 200);
  assert.equal(data.image.largeUrl, `/api/large/img-1?share=${encodeURIComponent(shareToken)}`);
});

test("withIndexLock serializes patchIndexItem with PATCH, DELETE, and upload commit without losing updates", async () => {
  const meta1 = metaFixture("img-1");
  const meta2 = metaFixture("img-2");
  const meta3 = metaFixture("img-3");
  const bucket = createBucket({
    seed: [
      ["meta/img-1.json", JSON.stringify(meta1)],
      ["meta/img-2.json", JSON.stringify(meta2)],
      ["meta/img-3.json", JSON.stringify(meta3)],
      ["images/img-3/img-3.jpg", new Uint8Array([1])],
      ["thumbs/img-3/img-3.jpg", new Uint8Array([2])],
      [INDEX_KEY, JSON.stringify([projectImage(meta1), projectImage(meta2), projectImage(meta3)])],
    ],
  });
  let inFlightIndexReads = 0;
  let peakIndexReads = 0;
  const baseGet = bucket.get.bind(bucket);
  bucket.get = async (key) => {
    if (key === INDEX_KEY) {
      inFlightIndexReads += 1;
      peakIndexReads = Math.max(peakIndexReads, inFlightIndexReads);
    }
    const result = await baseGet(key);
    if (key === INDEX_KEY) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlightIndexReads -= 1;
    }
    return result;
  };
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };
  const token = await createAdminToken(env);
  const uploadForm = new FormData();
  uploadForm.set("image", new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], "img-4.jpg", { type: "image/jpeg" }));

  const [patched, updated, deleted, uploaded] = await Promise.all([
    patchIndexItem(env, "img-1", { tags: ["并发标签"] }),
    onRequestPatch({
      request: new Request("https://example.com/api/images/img-2", {
        method: "PATCH",
        headers: await adminHeaders(env),
        body: JSON.stringify({ hidden: true }),
      }),
      params: { id: "img-2" },
      env,
    }),
    onRequestDelete({
      request: new Request("https://example.com/api/images/img-3", {
        method: "DELETE",
        headers: { "x-admin-token": token },
      }),
      params: { id: "img-3" },
      env,
    }),
    uploadImage({
      request: new Request("https://example.com/api/images", {
        method: "POST",
        headers: { "x-admin-token": token },
        body: uploadForm,
      }),
      env,
    }),
  ]);

  assert.equal(patched, true);
  assert.equal(updated.status, 200);
  assert.equal(deleted.status, 200);
  assert.equal(uploaded.status, 201);
  assert.equal(peakIndexReads, 1, "index reads inside withIndexLock must not overlap");
  const uploadedId = (await uploaded.json()).image.id;

  const index = JSON.parse(bucket.objects.get(INDEX_KEY));
  assert.deepEqual(index.find((item) => item.id === "img-1").tags, ["并发标签"], "patchIndexItem tags must persist");
  assert.equal(index.find((item) => item.id === "img-2").hidden, true, "PATCH hidden must persist");
  assert.equal(index.some((item) => item.id === "img-3"), false, "delete must not be reverted");
  assert.equal(index.some((item) => item.id === uploadedId), true, "upload must not be overwritten");
});

test("PATCH rereads latestMeta inside withIndexLock so concurrent background tags are preserved", async () => {
  const meta = metaFixture("img-1", { tags: [] });
  const bucket = createBucket({
    seed: [
      ["meta/img-1.json", JSON.stringify(meta)],
      [INDEX_KEY, JSON.stringify([projectImage(meta)])],
    ],
  });
  let metaReads = 0;
  const baseGet = bucket.get.bind(bucket);
  bucket.get = async (key) => {
    if (key === "meta/img-1.json") {
      metaReads += 1;
      if (metaReads === 2) {
        const current = JSON.parse(String(bucket.objects.get(key)));
        bucket.objects.set(key, JSON.stringify({ ...current, tags: ["后台新标签"] }));
      }
    }
    return baseGet(key);
  };
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const response = await onRequestPatch({
    request: await patchRequest(env, { hidden: true }),
    params: { id: "img-1" },
    env,
  });

  assert.equal(response.status, 200);
  const index = JSON.parse(String(bucket.objects.get(INDEX_KEY)));
  assert.equal(index[0].hidden, true);
  assert.deepEqual(index[0].tags, ["后台新标签"]);
});

test("PATCH removes image from index when latestMeta disappears before lock reread", async () => {
  const meta1 = metaFixture("img-1");
  const meta2 = metaFixture("img-2");
  const bucket = createBucket({
    seed: [
      ["meta/img-1.json", JSON.stringify(meta1)],
      ["meta/img-2.json", JSON.stringify(meta2)],
      [INDEX_KEY, JSON.stringify([projectImage(meta1), projectImage(meta2)])],
    ],
  });
  let metaReads = 0;
  const baseGet = bucket.get.bind(bucket);
  bucket.get = async (key) => {
    if (key === "meta/img-1.json") {
      metaReads += 1;
      if (metaReads === 2) bucket.objects.delete(key);
    }
    return baseGet(key);
  };
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const response = await onRequestPatch({
    request: await patchRequest(env, { hidden: true }),
    params: { id: "img-1" },
    env,
  });

  assert.equal(response.status, 200);
  const index = JSON.parse(String(bucket.objects.get(INDEX_KEY)));
  assert.deepEqual(index.map((item) => item.id), ["img-2"]);
});
