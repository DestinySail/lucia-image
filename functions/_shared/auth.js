import { logError, logWarn, requestIdOf } from "./log.js";

const encoder = new TextEncoder();
const TOKEN_TTL_MS = 8 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 60_000;
const MAX_LOGIN_ATTEMPTS = 5;

/**
 * Verify the admin password for a login attempt.
 * Returns `{ ok, reason }` so callers can answer 429 (rate limited) separately from 401 (wrong password).
 * `reason` is one of: "ok" | "invalid-credentials" | "rate-limited" | "unavailable".
 */
export async function authenticateAdmin(request, env) {
  const expected = env?.ADMIN_PASSWORD;
  const actual = request.headers.get("x-admin-password");
  if (typeof expected !== "string" || !expected || !actual) return { ok: false, reason: "invalid-credentials" };

  // ponytail: 没有限流存储时 fail-closed，但不能把"配置缺失"报成 429（那是"你太频繁了"，会误导客户端与告警）。
  if (!env.IMAGE_BUCKET) return { ok: false, reason: "unavailable" };

  let allowed;
  try {
    allowed = await consumeLoginAttempt(request, env);
  } catch (error) {
    logError("auth_rate_store_unavailable", {
      requestId: requestIdOf(request),
      message: "login rate limit unavailable",
      error,
    }, env);
    return { ok: false, reason: "unavailable" };
  }
  if (!allowed) return { ok: false, reason: "rate-limited" };
  if (!(await fixedHashEquals(expected, actual))) return { ok: false, reason: "invalid-credentials" };
  return { ok: true, reason: "ok" };
}

function signingSecret(env) {
  if (typeof env?.ADMIN_TOKEN_SECRET === "string" && env.ADMIN_TOKEN_SECRET.trim()) {
    return env.ADMIN_TOKEN_SECRET.trim();
  }
  return env.ADMIN_PASSWORD;
}

export async function createAdminToken(env) {
  if (typeof env.ADMIN_PASSWORD !== "string" || !env.ADMIN_PASSWORD) {
    throw new Error("ADMIN_PASSWORD is not configured");
  }
  const expiresAt = String(Date.now() + TOKEN_TTL_MS);
  return `${expiresAt}.${await sign(tokenPayload(expiresAt, env), signingSecret(env))}`;
}

export async function isAdmin(request, env) {
  const token = request.headers.get("x-admin-token");
  const separator = token?.indexOf(".") ?? -1;
  if (typeof env.ADMIN_PASSWORD !== "string" || !env.ADMIN_PASSWORD || separator < 1) return false;

  const expiresAt = token.slice(0, separator);
  const signature = token.slice(separator + 1);
  if (!Number.isFinite(Number(expiresAt)) || Number(expiresAt) < Date.now()) return false;
  return fixedStringEquals(signature, await sign(tokenPayload(expiresAt, env), signingSecret(env)));
}

/** HMAC payload: optional ADMIN_TOKEN_VERSION makes all previous tokens invalid without changing the password. */
export function tokenPayload(expiresAt, env) {
  const configured = env?.ADMIN_TOKEN_VERSION;
  // ponytail: `ADMIN_TOKEN_VERSION = 1` in wrangler.toml must still revoke tokens; silently ignoring non-strings made
  // emergency revocation a no-op. Normalize with String() and warn once per isolate so the misconfiguration is visible.
  const version = normalizeTokenVersion(configured, env);
  return version ? `${version}.${expiresAt}` : String(expiresAt);
}

let warnedTokenVersionType = false;

function normalizeTokenVersion(configured, env) {
  if (configured === undefined || configured === null) return "";
  if (typeof configured !== "string" && !warnedTokenVersionType) {
    warnedTokenVersionType = true;
    logWarn("token_version_normalized", {
      message: `ADMIN_TOKEN_VERSION should be a string, received ${typeof configured}; normalizing with String()`,
      receivedType: typeof configured,
    }, env);
  }
  return String(configured).trim();
}

async function fixedHashEquals(leftValue, rightValue) {
  const [leftHash, rightHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(leftValue)),
    crypto.subtle.digest("SHA-256", encoder.encode(rightValue)),
  ]);

  const left = new Uint8Array(leftHash);
  const right = new Uint8Array(rightHash);
  let difference = 0;
  for (let i = 0; i < left.length; i += 1) difference |= left[i] ^ right[i];
  return difference === 0;
}

async function sign(value, secret) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value)));
  return bytesToHex(bytes);
}

function fixedStringEquals(left, right) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let i = 0; i < left.length; i += 1) difference |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return difference === 0;
}

async function consumeLoginAttempt(request, env) {
  if (!env.IMAGE_BUCKET) return false;
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const ipHash = await crypto.subtle.digest("SHA-256", encoder.encode(ip));
  const now = Date.now();
  const base = `auth-rate/${bytesToHex(new Uint8Array(ipHash))}/`;
  const minute = Math.floor(now / LOGIN_WINDOW_MS);
  const currentPrefix = `${base}${minute}/`;
  await env.IMAGE_BUCKET.put(`${currentPrefix}${now}-${crypto.randomUUID()}`, "");

  // ponytail: R2 的 PUT/LIST 全局强一致，但并发突发不是原子计数；需要严格上限时迁到独立 Worker Rate Limiting binding。
  const current = await env.IMAGE_BUCKET.list({ prefix: currentPrefix, limit: 1000 });
  let recent = countRecent(current.objects, now);
  if (recent <= MAX_LOGIN_ATTEMPTS) {
    const previous = await env.IMAGE_BUCKET.list({ prefix: `${base}${minute - 1}/`, limit: 1000 });
    recent += countRecent(previous.objects, now);
  }
  return recent <= MAX_LOGIN_ATTEMPTS;
}

function countRecent(objects, now) {
  return objects.filter((object) => {
    const filename = object.key.slice(object.key.lastIndexOf("/") + 1);
    return Number(filename.split("-", 1)[0]) >= now - LOGIN_WINDOW_MS;
  }).length;
}

function bytesToHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
