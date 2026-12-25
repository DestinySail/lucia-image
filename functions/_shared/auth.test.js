import assert from "node:assert/strict";
import { test } from "node:test";
import { authenticateAdmin, createAdminToken, isAdmin, tokenPayload } from "./auth.js";

function requestWithToken(token) {
  return new Request("https://example.com/api/images", {
    headers: token ? { "x-admin-token": token } : {},
  });
}

function rateLimitBucket() {
  const keys = new Set();
  return {
    keys,
    put: async (key) => keys.add(key),
    list: async ({ prefix }) => ({
      objects: [...keys].filter((key) => key.startsWith(prefix)).map((key) => ({ key })),
      truncated: false,
    }),
    delete: async (key) => keys.delete(key),
  };
}

function loginRequest(password, ip = "192.0.2.10") {
  return new Request("https://example.com/api/auth", {
    method: "POST",
    headers: password ? { "x-admin-password": password, "cf-connecting-ip": ip } : { "cf-connecting-ip": ip },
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

test("tokenPayload normalizes a numeric ADMIN_TOKEN_VERSION and warns once (B-24)", () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(String(message));
  try {
    assert.equal(tokenPayload("1", { ADMIN_TOKEN_VERSION: 1 }), "1.1");
    assert.equal(tokenPayload("1", { ADMIN_TOKEN_VERSION: 2 }), "2.1");
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(warnings.length, 1, "a misconfigured ADMIN_TOKEN_VERSION should warn exactly once per isolate");
  assert.match(warnings[0], /ADMIN_TOKEN_VERSION/);
});

test("a numeric ADMIN_TOKEN_VERSION still revokes previously signed tokens (B-24)", async () => {
  const plain = { ADMIN_PASSWORD: "secret" };
  const numeric = { ADMIN_PASSWORD: "secret", ADMIN_TOKEN_VERSION: 1 };
  const numericAsString = { ADMIN_PASSWORD: "secret", ADMIN_TOKEN_VERSION: "1" };
  const oldToken = await createAdminToken(plain);
  const numericToken = await createAdminToken(numeric);

  assert.equal(await isAdmin(requestWithToken(oldToken), numeric), false);
  assert.equal(await isAdmin(requestWithToken(numericToken), numericAsString), true);
  assert.equal(await isAdmin(requestWithToken(numericToken), numeric), true);
});

test("authenticateAdmin reports why a login attempt was rejected (B-8)", async () => {
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: rateLimitBucket() };

  assert.deepEqual(await authenticateAdmin(loginRequest("secret"), env), { ok: true, reason: "ok" });
  assert.deepEqual(await authenticateAdmin(loginRequest("wrong"), env), { ok: false, reason: "invalid-credentials" });
  assert.deepEqual(
    await authenticateAdmin(new Request("https://example.com/api/auth"), env),
    { ok: false, reason: "invalid-credentials" },
  );
  // 未配置限流存储时是"不可用"，不是"被限流"：调用方必须仍回 401。
  assert.deepEqual(
    await authenticateAdmin(loginRequest("secret"), { ADMIN_PASSWORD: "secret" }),
    { ok: false, reason: "unavailable" },
  );
});

test("authenticateAdmin separates rate limiting from a wrong password (B-8)", async () => {
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: rateLimitBucket() };
  const reasons = [];
  for (let attempt = 0; attempt < 6; attempt += 1) {
    reasons.push((await authenticateAdmin(loginRequest("wrong"), env)).reason);
  }

  assert.deepEqual(reasons.slice(0, 5), Array(5).fill("invalid-credentials"));
  assert.equal(reasons[5], "rate-limited");
  // 限流优先于密码校验：窗口内即使密码正确也拿不到 token。
  assert.equal((await authenticateAdmin(loginRequest("secret"), env)).reason, "rate-limited");
});

test("ADMIN_TOKEN_SECRET isolates HMAC signing from ADMIN_PASSWORD (B-25)", async () => {
  const passwordOnly = { ADMIN_PASSWORD: "secret" };
  const withSecret = { ADMIN_PASSWORD: "secret", ADMIN_TOKEN_SECRET: "  separate-signing-key  " };
  const blankSecret = { ADMIN_PASSWORD: "secret", ADMIN_TOKEN_SECRET: "   " };

  const passwordToken = await createAdminToken(passwordOnly);
  const secretToken = await createAdminToken(withSecret);
  const blankSecretToken = await createAdminToken(blankSecret);

  assert.equal(await isAdmin(requestWithToken(secretToken), withSecret), true);
  assert.equal(await isAdmin(requestWithToken(secretToken), passwordOnly), false);
  assert.equal(await isAdmin(requestWithToken(passwordToken), withSecret), false);
  assert.equal(await isAdmin(requestWithToken(blankSecretToken), passwordOnly), true);
});
