import assert from "node:assert/strict";
import { test } from "node:test";
import { createAdminToken, isAdmin, tokenPayload } from "./auth.js";

function requestWithToken(token) {
  return new Request("https://example.com/api/images", {
    headers: token ? { "x-admin-token": token } : {},
  });
}

test("tokenPayload omits version when ADMIN_TOKEN_VERSION is unset", () => {
  assert.equal(tokenPayload("123", {}), "123");
  assert.equal(tokenPayload("123", { ADMIN_TOKEN_VERSION: "" }), "123");
  assert.equal(tokenPayload("123", { ADMIN_TOKEN_VERSION: "  " }), "123");
});

test("tokenPayload prefixes a trimmed version when set", () => {
  assert.equal(tokenPayload("123", { ADMIN_TOKEN_VERSION: "v2" }), "v2.123");
  assert.equal(tokenPayload("123", { ADMIN_TOKEN_VERSION: " v3 " }), "v3.123");
});

test("createAdminToken / isAdmin work without a version (compat)", async () => {
  const env = { ADMIN_PASSWORD: "secret" };
  const token = await createAdminToken(env);
  assert.equal(await isAdmin(requestWithToken(token), env), true);
  assert.equal(await isAdmin(requestWithToken(`${token}x`), env), false);
  assert.equal(await isAdmin(requestWithToken(""), env), false);
});

test("ADMIN_TOKEN_VERSION invalidates tokens signed without that version", async () => {
  const plain = { ADMIN_PASSWORD: "secret" };
  const versioned = { ADMIN_PASSWORD: "secret", ADMIN_TOKEN_VERSION: "rotate-1" };
  const oldToken = await createAdminToken(plain);
  const newToken = await createAdminToken(versioned);

  assert.equal(await isAdmin(requestWithToken(oldToken), plain), true);
  assert.equal(await isAdmin(requestWithToken(oldToken), versioned), false);
  assert.equal(await isAdmin(requestWithToken(newToken), versioned), true);
  assert.equal(await isAdmin(requestWithToken(newToken), plain), false);
});

test("expired tokens fail even with a valid signature shape", async () => {
  const env = { ADMIN_PASSWORD: "secret" };
  const expired = `1.${(await createAdminToken(env)).split(".")[1]}`;
  // Signature was for a different expiresAt payload, so this must fail.
  assert.equal(await isAdmin(requestWithToken(expired), env), false);
});
