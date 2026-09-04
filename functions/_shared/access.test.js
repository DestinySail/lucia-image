import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canReadImage,
  createShareToken,
  hashShareToken,
  imageVisibility,
  verifyShareToken,
} from "./access.js";

test("imageVisibility defaults invalid values to private", () => {
  assert.equal(imageVisibility(undefined), "private");
  assert.equal(imageVisibility({}), "private");
  assert.equal(imageVisibility({ visibility: "invalid" }), "private");
  assert.equal(imageVisibility({ visibility: "public" }), "public");
  assert.equal(imageVisibility({ visibility: "unlisted" }), "unlisted");
});

test("canReadImage allows public and admin, rejects anonymous private", async () => {
  const env = { ADMIN_PASSWORD: "secret" };
  assert.equal(await canReadImage(new Request("https://example.com/x"), env, { visibility: "public" }), true);
  assert.equal(await canReadImage(new Request("https://example.com/x"), env, { visibility: "private" }), false);
  assert.equal(await canReadImage(new Request("https://example.com/x"), env, { visibility: "unlisted" }), false);
});

test("share tokens open unlisted images only with a matching token", async () => {
  const env = { ADMIN_PASSWORD: "secret" };
  const token = createShareToken();
  const hash = await hashShareToken(token);
  const meta = { visibility: "unlisted", shareTokenHash: hash };

  assert.equal(token.length, 64);
  assert.equal(await verifyShareToken(token, hash), true);
  assert.equal(
    await canReadImage(new Request(`https://example.com/x?share=${token}`), env, meta),
    true,
  );
  assert.equal(
    await canReadImage(new Request("https://example.com/x?share=not-a-valid-token"), env, meta),
    false,
  );

  const tampered = `${token.slice(0, -1)}${token.endsWith("0") ? "1" : "0"}`;
  assert.equal(await verifyShareToken(tampered, hash), false);
  assert.equal(await verifyShareToken("short", hash), false);
  assert.equal(await verifyShareToken(token, "0".repeat(63)), false);
});
