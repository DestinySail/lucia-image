import assert from "node:assert/strict";
import { test } from "node:test";
import { rebuildR2Index } from "../../scripts/rebuild-r2-index.mjs";

const silentLog = { log() {}, warn() {}, error() {} };

function createMockFetch(objects, handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method || "GET";
    const parsed = new URL(String(url));
    calls.push({ method, url: String(url), pathname: parsed.pathname, body: init.body });

    if (handler) {
      const custom = await handler({ method, url: parsed, init, calls });
      if (custom) return custom;
    }

    const marker = "/objects";
    const idx = parsed.pathname.indexOf(marker);
    const suffix = parsed.pathname.slice(idx + marker.length);
    if (!suffix) {
      const keys = [...objects.keys()].filter((key) => key.startsWith("meta/"));
      return new Response(JSON.stringify({
        success: true,
        result: keys.map((key) => ({ key })),
        result_info: { is_truncated: false },
      }), { status: 200 });
    }

    const key = decodeURIComponent(suffix.slice(1));
    if (method === "GET") {
      if (!objects.has(key)) return new Response("not found", { status: 404 });
      return new Response(objects.get(key), { status: 200 });
    }
    if (method === "PUT") {
      objects.set(key, String(init.body));
      return new Response("ok", { status: 200 });
    }
    return new Response("method not allowed", { status: 405 });
  };
  return { fetchImpl, calls };
}

test("excludes meta/_index.stamp.json and writes stamp after index", async () => {
  const objects = new Map([
    ["meta/_index.json", "[]"],
    ["meta/_index.stamp.json", JSON.stringify({ count: 0, builtAt: "2026-01-01T00:00:00.000Z" })],
    ["meta/a.json", JSON.stringify({ id: "a", name: "a.jpg", uploadedAt: "2026-01-02T00:00:00.000Z", visibility: "public" })],
  ]);
  const { fetchImpl, calls } = createMockFetch(objects);

  const result = await rebuildR2Index({
    token: "t",
    account: "acc",
    bucket: "b",
    fetchImpl,
    retryDelayMs: 0,
    log: silentLog,
  });

  assert.equal(result.count, 1);
  const putKeys = calls
    .filter((call) => call.method === "PUT")
    .map((call) => decodeURIComponent(call.pathname.split("/objects/")[1]));
  assert.deepEqual(putKeys, ["meta/_index.json", "meta/_index.stamp.json"]);
  assert.deepEqual(JSON.parse(objects.get("meta/_index.json")).map((item) => item.id), ["a"]);
  assert.equal(JSON.parse(objects.get("meta/_index.stamp.json")).count, 1);
});

test("aborts without uploading meta/_index.json when a single meta read exhausts retries", async () => {
  const objects = new Map([
    ["meta/a.json", JSON.stringify({ id: "a", name: "a.jpg", uploadedAt: "2026-01-02T00:00:00.000Z" })],
    ["meta/bad.json", JSON.stringify({ id: "bad", name: "bad.jpg", uploadedAt: "2026-01-03T00:00:00.000Z" })],
  ]);
  let badAttempts = 0;
  const { fetchImpl, calls } = createMockFetch(objects, ({ method, url }) => {
    if (method === "GET" && url.pathname.endsWith(encodeURIComponent("meta/bad.json"))) {
      badAttempts += 1;
      return new Response("server error", { status: 500 });
    }
    return null;
  });

  await assert.rejects(() => rebuildR2Index({
    token: "t",
    account: "acc",
    bucket: "b",
    fetchImpl,
    maxRetries: 2,
    retryDelayMs: 0,
    log: silentLog,
  }));

  assert.equal(badAttempts, 3);
  assert.equal(calls.some((call) => call.method === "PUT"), false);
});

test("retries transient 500 and completes with synced _index.stamp.json", async () => {
  const objects = new Map([
    ["meta/a.json", JSON.stringify({ id: "a", name: "a.jpg", uploadedAt: "2026-01-02T00:00:00.000Z", visibility: "private" })],
  ]);
  let aAttempts = 0;
  const { fetchImpl } = createMockFetch(objects, ({ method, url }) => {
    if (method === "GET" && url.pathname.endsWith(encodeURIComponent("meta/a.json"))) {
      aAttempts += 1;
      if (aAttempts === 1) return new Response("transient", { status: 500 });
    }
    return null;
  });

  const result = await rebuildR2Index({
    token: "t",
    account: "acc",
    bucket: "b",
    fetchImpl,
    maxRetries: 2,
    retryDelayMs: 0,
    log: silentLog,
  });

  assert.equal(aAttempts, 2);
  assert.equal(result.count, 1);
  assert.equal(JSON.parse(objects.get("meta/_index.stamp.json")).count, 1);
});

test("heals collection visibility drift by writing per-image meta before uploading index", async () => {
  const objects = new Map([
    ["collections/_index.json", JSON.stringify([
      { id: "col-pub", visibility: "public" },
      { id: "col-priv", visibility: "private" },
    ])],
    ["meta/a.json", JSON.stringify({
      id: "a",
      name: "a.jpg",
      uploadedAt: "2026-01-02T00:00:00.000Z",
      visibility: "public",
      collectionIds: ["col-pub", "col-priv"],
    })],
  ]);
  const { fetchImpl, calls } = createMockFetch(objects);

  const result = await rebuildR2Index({
    token: "t",
    account: "acc",
    bucket: "b",
    fetchImpl,
    retryDelayMs: 0,
    log: silentLog,
  });

  assert.equal(result.healedCount, 1);
  const putKeys = calls
    .filter((call) => call.method === "PUT")
    .map((call) => decodeURIComponent(call.pathname.split("/objects/")[1]));
  assert.deepEqual(putKeys, ["meta/a.json", "meta/_index.json", "meta/_index.stamp.json"]);
  assert.equal(JSON.parse(objects.get("meta/a.json")).visibility, "private");
  assert.equal(JSON.parse(objects.get("meta/_index.json"))[0].visibility, "private");
});
