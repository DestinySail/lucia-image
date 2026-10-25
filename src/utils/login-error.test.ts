import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LOGIN_FAILURE_MESSAGE,
  LOGIN_RATE_LIMIT_FALLBACK_SECONDS,
  LOGIN_WRONG_PASSWORD_MESSAGE,
  loginFailureMessage,
  parseRetryAfterSeconds,
} from "./login-error.ts";

test("retry-after seconds are parsed from the backend contract", () => {
  assert.equal(parseRetryAfterSeconds("60"), 60);
  assert.equal(parseRetryAfterSeconds(" 15 "), 15);
  assert.equal(parseRetryAfterSeconds("0"), 1);
});

test("a missing or malformed retry-after falls back to a minute", () => {
  assert.equal(parseRetryAfterSeconds(null), LOGIN_RATE_LIMIT_FALLBACK_SECONDS);
  assert.equal(parseRetryAfterSeconds(undefined), LOGIN_RATE_LIMIT_FALLBACK_SECONDS);
  assert.equal(parseRetryAfterSeconds("soon"), LOGIN_RATE_LIMIT_FALLBACK_SECONDS);
  assert.equal(parseRetryAfterSeconds(""), LOGIN_RATE_LIMIT_FALLBACK_SECONDS);
});

test("an http-date retry-after is converted to remaining seconds", () => {
  const now = Date.parse("2026-10-25T12:00:00Z");
  const header = new Date(now + 45_000).toUTCString();

  assert.equal(parseRetryAfterSeconds(header, now), 45);
  // 已经过去的日期不会再让人等一个负数
  assert.equal(parseRetryAfterSeconds(new Date(now - 5_000).toUTCString(), now), 1);
});

test("429 becomes a rate-limit message instead of a wrong password", () => {
  assert.equal(loginFailureMessage(429, "60"), "登录尝试过于频繁，请 60 秒后再试。");
  assert.equal(
    loginFailureMessage(429, null),
    `登录尝试过于频繁，请 ${LOGIN_RATE_LIMIT_FALLBACK_SECONDS} 秒后再试。`,
  );
  assert.equal(loginFailureMessage(429, "90"), "登录尝试过于频繁，请 90 秒后再试。");
});

test("401 stays a wrong-password message even if a retry-after header leaks in", () => {
  assert.equal(loginFailureMessage(401), LOGIN_WRONG_PASSWORD_MESSAGE);
  assert.equal(loginFailureMessage(401, "60"), LOGIN_WRONG_PASSWORD_MESSAGE);
  assert.equal(loginFailureMessage(403), LOGIN_WRONG_PASSWORD_MESSAGE);
});

test("a server error is not reported as a wrong password", () => {
  assert.equal(loginFailureMessage(500), LOGIN_FAILURE_MESSAGE);
  assert.equal(loginFailureMessage(503, "60"), LOGIN_FAILURE_MESSAGE);
  assert.notEqual(loginFailureMessage(500), LOGIN_WRONG_PASSWORD_MESSAGE);
});
