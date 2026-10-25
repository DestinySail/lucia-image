import assert from "node:assert/strict";
import { test } from "node:test";
import { onRequestPost } from "../api/auth.js";

const IP = "198.51.100.7";

function rateLimitBucket() {
  const keys = new Set();
  return {
    put: async (key) => keys.add(key),
    list: async ({ prefix }) => ({
      objects: [...keys].filter((key) => key.startsWith(prefix)).map((key) => ({ key })),
      truncated: false,
    }),
    delete: async (key) => keys.delete(key),
  };
}

function loginRequest(password) {
  return new Request("https://example.com/api/auth", {
    method: "POST",
    headers: { "x-admin-password": password, "cf-connecting-ip": IP },
  });
}

test("POST /api/auth returns a token for the correct password", async () => {
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: rateLimitBucket() };
  const response = await onRequestPost({ request: loginRequest("secret"), env });
  const data = await response.json();

  assert.equal(response.status, 200);
  assert.equal(data.ok, true);
  assert.equal(typeof data.token, "string");
  assert.equal(response.headers.get("set-cookie"), null);
});

test("POST /api/auth answers 429 with Retry-After once the login window is exhausted (B-8)", async () => {
  const env = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: rateLimitBucket() };
  const statuses = [];
  let response;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    response = await onRequestPost({ request: loginRequest("wrong"), env });
    statuses.push(response.status);
  }

  assert.deepEqual(statuses.slice(0, 5), [401, 401, 401, 401, 401], "wrong passwords stay 401 before the limit");
  assert.equal(response.status, 429, "the attempt past the limit must not be reported as a wrong password");
  assert.equal(response.headers.get("retry-after"), "60");
});

test("POST /api/auth keeps 401 when the rate-limit store is unavailable (B-8)", async () => {
  const response = await onRequestPost({ request: loginRequest("secret"), env: { ADMIN_PASSWORD: "secret" } });

  assert.equal(response.status, 401, "a missing rate-limit store is a config problem, not client abuse");
  assert.equal(response.headers.get("retry-after"), null);
});
