const encoder = new TextEncoder();
const TOKEN_TTL_MS = 8 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 60_000;
const MAX_LOGIN_ATTEMPTS = 5;

export async function authenticateAdmin(request, env) {
  const expected = env.ADMIN_PASSWORD;
  const actual = request.headers.get("x-admin-password");
  if (typeof expected !== "string" || !expected || !actual) return false;

  try {
    if (!(await consumeLoginAttempt(request, env))) return false;
  } catch {
    return false;
  }

  return fixedHashEquals(expected, actual);
}

export async function createAdminToken(env) {
  const expiresAt = String(Date.now() + TOKEN_TTL_MS);
  return `${expiresAt}.${await sign(tokenPayload(expiresAt, env), env.ADMIN_PASSWORD)}`;
}

export async function isAdmin(request, env) {
  const token = request.headers.get("x-admin-token");
  const separator = token?.indexOf(".") ?? -1;
  if (typeof env.ADMIN_PASSWORD !== "string" || !env.ADMIN_PASSWORD || separator < 1) return false;

  const expiresAt = token.slice(0, separator);
  const signature = token.slice(separator + 1);
  if (!Number.isFinite(Number(expiresAt)) || Number(expiresAt) < Date.now()) return false;
  return fixedStringEquals(signature, await sign(tokenPayload(expiresAt, env), env.ADMIN_PASSWORD));
}

/** HMAC payload: optional ADMIN_TOKEN_VERSION makes all previous tokens invalid without changing the password. */
export function tokenPayload(expiresAt, env) {
  const version = typeof env?.ADMIN_TOKEN_VERSION === "string" ? env.ADMIN_TOKEN_VERSION.trim() : "";
  return version ? `${version}.${expiresAt}` : String(expiresAt);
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
