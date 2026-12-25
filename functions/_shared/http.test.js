import assert from "node:assert/strict";
import { test } from "node:test";
import { contentDispositionInline, encodeRfc5987, jsonResponse, mediaHeaders } from "./http.js";

test("jsonResponse sets standard JSON security headers and merges extraHeaders", async () => {
  const response = jsonResponse({ ok: true }, 201, { "x-custom": "1" });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-custom"), "1");
  assert.deepEqual(await response.json(), { ok: true });
});

test("encodeRfc5987 percent-encodes single quotes, parens, and asterisks", () => {
  assert.equal(encodeRfc5987("a'b(c)d*e.jpg"), "a%27b%28c%29d%2Ae.jpg");
});

test("contentDispositionInline encodes Chinese filenames with ASCII fallback", () => {
  assert.equal(
    contentDispositionInline("我的照片.jpg"),
    `inline; filename="____.jpg"; filename*=UTF-8''%E6%88%91%E7%9A%84%E7%85%A7%E7%89%87.jpg`,
  );
  assert.equal(
    contentDispositionInline("照片"),
    `inline; filename="image"; filename*=UTF-8''%E7%85%A7%E7%89%87`,
  );
});

test("contentDispositionInline strips control chars, CRLF, quotes, and backslashes", () => {
  assert.equal(
    contentDispositionInline('a"b\\c\r\n\u0000\u007fd.png'),
    `inline; filename="a_b_cd.png"; filename*=UTF-8''a%22b%5Ccd.png`,
  );
  assert.equal(
    contentDispositionInline("cat's (1)*2.jpg"),
    `inline; filename="cat's (1)*2.jpg"; filename*=UTF-8''cat%27s%20%281%29%2A2.jpg`,
  );
});

test("contentDispositionInline falls back to image for empty or control-only names", () => {
  for (const name of ["", "   ", null, undefined, "\r\n\t\u0000"]) {
    assert.equal(contentDispositionInline(name), `inline; filename="image"; filename*=UTF-8''image`);
  }
});

test("mediaHeaders sets public/private cache policies without cdn-cache-control", () => {
  const pub = mediaHeaders({ name: "风景.webp" }, "image/webp", true);
  assert.equal(pub["content-type"], "image/webp");
  assert.equal(pub["cache-control"], "public, max-age=31536000, immutable");
  assert.equal(pub["x-content-type-options"], "nosniff");
  assert.equal("cdn-cache-control" in pub, false);
  assert.equal(pub["content-disposition"], `inline; filename="__.webp"; filename*=UTF-8''%E9%A3%8E%E6%99%AF.webp`);

  const priv = mediaHeaders({ name: "secret.png" }, "image/png", false);
  assert.equal(priv["cache-control"], "private, no-store");
  assert.equal(priv["x-content-type-options"], "nosniff");
  assert.equal("cdn-cache-control" in priv, false);
});
