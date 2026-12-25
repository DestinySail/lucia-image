import assert from "node:assert/strict";
import { test } from "node:test";
import { createAdminToken } from "../_shared/auth.js";
import { createShareToken, hashShareToken } from "../_shared/access.js";
import { purgeImageCaches } from "../_shared/cache.js";
import { INDEX_KEY } from "../_shared/meta-index.js";
import { onRequestPost as login } from "./auth.js";
import { onRequestGet as getImage } from "./images/[id].js";
import { onRequestPost as uploadImage } from "./images/index.js";

const jpeg = (marker = 0) => new Uint8Array([0xff, 0xd8, 0xff, marker]);

function captureLogs() {
  const lines = [];
  const originals = { log: console.log, warn: console.warn, error: console.error };
  for (const method of ["log", "warn", "error"]) {
    console[method] = (...args) => lines.push(args.map(String).join(" "));
  }
  const restore = () => {
    console.log = originals.log;
    console.warn = originals.warn;
    console.error = originals.error;
  };
  const records = () => lines.map((line) => JSON.parse(line));
  return {
    lines,
    restore,
    records,
    events: () => records().map((record) => record.event),
    find: (event) => records().filter((record) => record.event === event),
  };
}

function createBucket({ failMarker, failIndexWrite = false } = {}) {
  const objects = new Map([[INDEX_KEY, JSON.stringify([])]]);
  return {
    objects,
    async put(key, body) {
      let value = body;
      if (body instanceof ReadableStream) value = new Uint8Array(await new Response(body).arrayBuffer());
      if (key.startsWith("images/") && value instanceof Uint8Array && value[3] === failMarker) {
        throw new Error("simulated media failure");
      }
      if (key === INDEX_KEY && failIndexWrite) throw new Error("simulated index write failure");
      objects.set(key, typeof value === "string" ? value : JSON.stringify(value));
    },
    async get(key) {
      if (!objects.has(key)) return null;
      const value = objects.get(key);
      return { json: async () => JSON.parse(String(value)) };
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

function batchForm(entries) {
  const form = new FormData();
  form.set("manifest", JSON.stringify(entries.map((_, index) => ({ clientId: `client-${index}` }))));
  entries.forEach((name, index) => {
    form.set(`image-${index}`, new File([jpeg(index)], name, { type: "image/jpeg" }));
    form.set(`thumbnail-${index}`, new File([jpeg(index)], "thumbnail.jpg", { type: "image/jpeg" }));
  });
  return form;
}

async function adminUpload(env, form, waitUntil) {
  return uploadImage({
    request: new Request("https://example.com/api/images", {
      method: "POST",
      headers: { "x-admin-token": await createAdminToken(env) },
      body: form,
    }),
    env,
    waitUntil,
  });
}

const tagsReply = (raw) => ({
  run: async (_model, input) => (input?.prompt === "agree" ? {} : { response: raw }),
});

test("uploads emit upload_ok / upload_failed / upload_batch (D2)", async () => {
  const bucket = createBucket({ failMarker: 1 });
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };
  const capture = captureLogs();
  try {
    const response = await adminUpload(env, batchForm(["one.jpg", "broken.jpg"]));
    assert.equal(response.status, 201);
  } finally {
    capture.restore();
  }

  const ok = capture.find("upload_ok");
  const failed = capture.find("upload_failed");
  const batch = capture.find("upload_batch");
  assert.equal(ok.length, 1);
  assert.equal(ok[0].level, "info");
  assert.equal(ok[0].clientId, "client-0");
  assert.equal(typeof ok[0].imageId, "string");
  assert.equal(typeof ok[0].ms, "number");
  assert.equal(failed.length, 1);
  assert.equal(failed[0].level, "error");
  assert.equal(failed[0].clientId, "client-1");
  assert.equal(failed[0].error.message, "simulated media failure");
  assert.equal(batch.length, 1);
  assert.equal(batch[0].requested, 2);
  assert.equal(batch[0].succeeded, 1);
  assert.equal(batch[0].failed, 1);
});

test("a failed index commit emits index_write_fail and still invalidates the index (D2)", async () => {
  const bucket = createBucket({ failIndexWrite: true });
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };
  const capture = captureLogs();
  try {
    const response = await adminUpload(env, batchForm(["one.jpg"]));
    assert.equal(response.status, 201);
  } finally {
    capture.restore();
  }

  const failures = capture.find("index_write_fail");
  assert.equal(failures.length, 1);
  assert.equal(failures[0].kind, "upload_commit");
  assert.equal(failures[0].error.message, "simulated index write failure");
  assert.equal(bucket.objects.has(INDEX_KEY), false, "the handler must still invalidate the index");
});

test("background tagging emits tag_ok and tag_fail (D2)", async () => {
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: createBucket(), AI: tagsReply('{"tags":["风景","天空"]}') };
  const pending = [];
  const capture = captureLogs();
  try {
    await adminUpload(env, batchForm(["tagged.jpg"]), (promise) => pending.push(promise));
    await Promise.all(pending);
  } finally {
    capture.restore();
  }

  const tagOk = capture.find("tag_ok");
  assert.equal(tagOk.length, 1);
  assert.equal(tagOk[0].tagCount, 2);
  assert.equal(tagOk[0].indexed, true);
  assert.equal(typeof tagOk[0].imageId, "string");

  const failingEnv = {
    ADMIN_PASSWORD: "secret",
    IMAGE_BUCKET: createBucket(),
    AI: {
      run: async (_model, input) => {
        if (input?.prompt === "agree") return {};
        throw new Error("model offline");
      },
    },
  };
  const failingPending = [];
  const captureAgain = captureLogs();
  try {
    await adminUpload(failingEnv, batchForm(["failed.jpg"]), (promise) => failingPending.push(promise));
    await Promise.all(failingPending);
  } finally {
    captureAgain.restore();
  }

  const tagFail = captureAgain.find("tag_fail");
  assert.equal(tagFail.length, 1);
  assert.equal(tagFail[0].level, "error");
  assert.equal(tagFail[0].error.message, "model offline");
  assert.ok(captureAgain.events().includes("tag_generation_failed"), "the AI failure itself is logged too");
});

test("share reads log imageId only, never the token (D2)", async () => {
  const shareToken = createShareToken();
  const meta = {
    id: "img-1",
    name: "photo.jpg",
    imageKey: "images/img-1/photo.jpg",
    thumbnailKey: null,
    contentType: "image/jpeg",
    tags: [],
    collectionIds: [],
    visibility: "unlisted",
    hidden: false,
    shareTokenHash: await hashShareToken(shareToken),
    uploadedAt: "2026-07-21T00:00:00.000Z",
  };
  const bucket = createBucket();
  bucket.objects.set("meta/img-1.json", JSON.stringify(meta));
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: bucket };

  const capture = captureLogs();
  let granted;
  let denied;
  try {
    granted = await getImage({
      request: new Request(`https://example.com/api/images/img-1?share=${shareToken}`),
      params: { id: "img-1" },
      env,
    });
    denied = await getImage({
      request: new Request(`https://example.com/api/images/img-1?share=${"a".repeat(64)}`),
      params: { id: "img-1" },
      env,
    });
  } finally {
    capture.restore();
  }

  assert.equal(granted.status, 200);
  assert.equal(denied.status, 404);
  const read = capture.find("share_read");
  assert.equal(read.length, 1);
  assert.equal(read[0].imageId, "img-1");
  assert.equal(capture.find("share_read_denied").length, 1);
  assert.equal(capture.find("share_read_denied")[0].imageId, "img-1");
  for (const line of capture.lines) {
    assert.equal(line.includes(shareToken), false, "the share token must never appear in a log line");
    assert.equal(line.includes("a".repeat(64)), false, "a rejected share token must never appear either");
  }
});

test("login success, failure and rate limiting each emit one event (D2)", async () => {
  const rateKeys = new Set();
  const bucket = {
    put: async (key) => rateKeys.add(key),
    list: async ({ prefix }) => ({
      objects: [...rateKeys].filter((key) => key.startsWith(prefix)).map((key) => ({ key })),
      truncated: false,
    }),
    delete: async (key) => rateKeys.delete(key),
  };
  const env = { ADMIN_PASSWORD: "correct horse battery staple", IMAGE_BUCKET: bucket };
  const loginRequest = (password) => new Request("https://example.com/api/auth", {
    method: "POST",
    headers: { "x-admin-password": password, "cf-connecting-ip": "192.0.2.77" },
  });

  const capture = captureLogs();
  const statuses = [];
  try {
    statuses.push((await login({ request: loginRequest("correct horse battery staple"), env })).status);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      statuses.push((await login({ request: loginRequest("wrong password"), env })).status);
    }
  } finally {
    capture.restore();
  }

  assert.equal(statuses[0], 200);
  assert.deepEqual(statuses.slice(1, 5), [401, 401, 401, 401]);
  assert.equal(statuses[5], 429, "the sixth attempt in the window is rate limited");
  assert.equal(capture.find("auth_login_ok").length, 1);
  assert.equal(capture.find("auth_login_failed").length, 4);
  assert.equal(capture.find("auth_login_failed")[0].reason, "invalid-credentials");
  assert.equal(capture.find("auth_rate_limited").length, 1);
  assert.equal(capture.find("auth_rate_limited")[0].retryAfterSeconds, 60);
});

test("cache purges emit a purge event with the number of URLs (D2)", async () => {
  const deleted = [];
  globalThis.caches = { default: { delete: async (request) => deleted.push(request.url) } };
  const env = { ANALYTICS: { writeDataPoint: () => {} } };
  const capture = captureLogs();
  try {
    await purgeImageCaches(new Request("https://example.com/api/images/img-1"), "img-1", {
      thumbnailVersion: "v7",
      env,
    });
  } finally {
    capture.restore();
    delete globalThis.caches;
  }

  assert.equal(deleted.length, 4, "raw + thumb + large + versioned thumb");
  const purge = capture.find("purge");
  assert.equal(purge.length, 1);
  assert.equal(purge[0].imageId, "img-1");
  assert.equal(purge[0].urlCount, 4);
  assert.equal(purge[0].versionedThumb, true);
});

test("no log line ever contains a password, an admin token or a full model output (D2 / D4)", async () => {
  const password = "correct horse battery staple";
  const modelOutput = `${"x".repeat(1000)}TAIL_MARKER_9F3${"y".repeat(1000)}`;
  const rateKeys = new Set();
  const rateBucket = {
    put: async (key) => rateKeys.add(key),
    list: async ({ prefix }) => ({
      objects: [...rateKeys].filter((key) => key.startsWith(prefix)).map((key) => ({ key })),
      truncated: false,
    }),
    delete: async (key) => rateKeys.delete(key),
  };
  const bucket = createBucket();
  const env = {
    ADMIN_PASSWORD: password,
    IMAGE_BUCKET: bucket,
    AI: tagsReply(modelOutput),
    ANALYTICS: { writeDataPoint: () => {} },
  };
  const shareToken = createShareToken();

  const capture = captureLogs();
  let adminToken;
  const failures = [];
  try {
    const loginResponse = await login({
      request: new Request("https://example.com/api/auth", {
        method: "POST",
        headers: { "x-admin-password": password, "cf-connecting-ip": "192.0.2.90" },
      }),
      env: { ...env, IMAGE_BUCKET: rateBucket },
    });
    adminToken = (await loginResponse.json()).token;

    const pending = [];
    await adminUpload(env, batchForm(["secret.jpg"]), (promise) => pending.push(promise));
    await Promise.all(pending);

    bucket.objects.set("meta/img-share.json", JSON.stringify({
      id: "img-share",
      name: "shared.jpg",
      imageKey: "images/img-share/shared.jpg",
      tags: [],
      collectionIds: [],
      visibility: "unlisted",
      hidden: false,
      shareTokenHash: await hashShareToken(shareToken),
    }));
    await getImage({
      request: new Request(`https://example.com/api/images/img-share?share=${shareToken}`),
      params: { id: "img-share" },
      env,
    });
  } catch (error) {
    failures.push(error);
  } finally {
    capture.restore();
  }

  assert.deepEqual(failures, []);
  assert.ok(capture.lines.length >= 5, "the flow must have produced log lines to inspect");
  for (const line of capture.lines) {
    assert.equal(line.includes(password), false, "the admin password must never be logged");
    assert.equal(line.includes(adminToken), false, "the signed admin token must never be logged");
    assert.equal(line.includes(shareToken), false, "the share token must never be logged");
    assert.equal(line.includes("TAIL_MARKER_9F3"), false, "model output is truncated before it is logged");
  }
  const raw = capture.find("tag_raw_response");
  assert.equal(raw.length, 1);
  assert.equal(raw[0].length, modelOutput.length, "the event reports the true length");
  assert.equal(raw[0].preview.length, 200, "and only a 200-character preview");
});
