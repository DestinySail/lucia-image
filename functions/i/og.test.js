import assert from "node:assert/strict";
import { test } from "node:test";
import { onRequestGet } from "./[id].js";

const DEFAULT_HTML = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8">
    <meta property="og:title" content="Lucia Image">
    <meta property="og:description" content="个人免费图床 · AI 智能标签 · 瀑布流浏览">
    <meta property="og:type" content="website">
    <meta property="og:url" content="https://bonvoyage.dpdns.org">
    <title>Lucia Image</title>
  </head>
  <body><div id="app"></div></body>
</html>`;

function createAssets() {
  return {
    fetch: async () => new Response(DEFAULT_HTML, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    }),
  };
}

function createBucket(entries, { throwOnGet = false } = {}) {
  const map = new Map(entries);
  return {
    async get(key) {
      if (throwOnGet) throw new Error("R2 unavailable");
      if (!map.has(key)) return null;
      const value = map.get(key);
      return { json: async () => structuredClone(value) };
    },
  };
}

test("injects OpenGraph and twitter:card tags for public images", async () => {
  const env = {
    ASSETS: createAssets(),
    IMAGE_BUCKET: createBucket([
      ["meta/pub-1.json", {
        id: "pub-1",
        name: "日落.jpg",
        visibility: "public",
        width: 1920,
        height: 1080,
        tags: ["日落", "天空", "海边", "云", "晚霞", "多余标签"],
      }],
    ]),
  };

  const response = await onRequestGet({
    env,
    params: { id: "pub-1" },
    request: new Request("https://gallery.example/i/pub-1"),
  });
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8");
  assert.match(html, /<title>日落\.jpg - Lucia Image<\/title>/);
  assert.match(html, /<meta property="og:title" content="日落\.jpg - Lucia Image">/);
  assert.match(html, /<meta property="og:description" content="1920×1080 · 日落 · 天空 · 海边 · 云 · 晚霞">/);
  assert.doesNotMatch(html, /多余标签/);
  assert.match(html, /<meta property="og:url" content="https:\/\/gallery\.example\/i\/pub-1">/);
  assert.match(html, /<meta property="og:image" content="https:\/\/gallery\.example\/api\/large\/pub-1">/);
  assert.match(html, /<meta name="twitter:card" content="summary_large_image">/);
});

test("escapes malicious HTML characters in filename and tags", async () => {
  const env = {
    ASSETS: createAssets(),
    IMAGE_BUCKET: createBucket([
      ["meta/xss.json", {
        id: "xss",
        name: `"><script>alert(1)</script>'&`,
        visibility: "public",
        tags: [`"><img src=x onerror=alert(2)>`],
      }],
    ]),
  };

  const response = await onRequestGet({
    env,
    params: { id: "xss" },
    request: new Request("https://gallery.example/i/xss"),
  });
  const html = await response.text();

  assert.doesNotMatch(html, /<script>/i);
  assert.doesNotMatch(html, /<img /i);
  assert.match(html, /&quot;&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;&#39;&amp;/);
  assert.match(html, /&quot;&gt;&lt;img src=x onerror=alert\(2\)&gt;/);
});

test("returns untouched default HTML for private and unlisted images even with share query", async () => {
  const env = {
    ASSETS: createAssets(),
    IMAGE_BUCKET: createBucket([
      ["meta/priv.json", { id: "priv", name: "secret-private.jpg", visibility: "private", tags: ["私密"] }],
      ["meta/unlist.json", { id: "unlist", name: "secret-unlisted.jpg", visibility: "unlisted", tags: ["分享"] }],
    ]),
  };

  for (const url of [
    ["priv", "https://gallery.example/i/priv"],
    ["unlist", "https://gallery.example/i/unlist?share=deadbeef"],
  ]) {
    const response = await onRequestGet({
      env,
      params: { id: url[0] },
      request: new Request(url[1]),
    });
    const html = await response.text();
    assert.equal(html, DEFAULT_HTML);
    assert.doesNotMatch(html, /secret-/);
  }
});

test("falls back to default HTML when meta is missing or R2 throws", async () => {
  const missingResp = await onRequestGet({
    env: { ASSETS: createAssets(), IMAGE_BUCKET: createBucket([]) },
    params: { id: "missing" },
    request: new Request("https://gallery.example/i/missing"),
  });
  assert.equal(await missingResp.text(), DEFAULT_HTML);

  const errorResp = await onRequestGet({
    env: { ASSETS: createAssets(), IMAGE_BUCKET: createBucket([], { throwOnGet: true }) },
    params: { id: "boom" },
    request: new Request("https://gallery.example/i/boom"),
  });
  assert.equal(await errorResp.text(), DEFAULT_HTML);
});
