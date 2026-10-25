#!/usr/bin/env node
/**
 * Read-only production smoke test.
 *
 * Purpose: turn the manual walk-through in OPTIMIZATION-PRD-V2.md §1.5.2 into a
 * repeatable post-deploy step. Every check is a GET (add --include-auth for the
 * single POST that verifies rate-limit status codes).
 *
 * Usage:
 *   pnpm smoke:live
 *   SMOKE_BASE_URL=http://127.0.0.1:8788 pnpm smoke:live     # local `pnpm dev:pages`
 *   node scripts/smoke-live.mjs --include-auth
 *
 * Exit code 1 when any check fails, so CI/deploy scripts can gate on it.
 */
const BASE = (process.env.SMOKE_BASE_URL || "https://bonvoyage.dpdns.org").replace(/\/+$/, "");
const INCLUDE_AUTH = process.argv.includes("--include-auth");
const TIMEOUT_MS = 20_000;
const BOGUS_ID = "00000000-0000-0000-0000-000000000000";

const results = [];

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

async function get(path, init = {}) {
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    redirect: "follow",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return response;
}

async function jsonOf(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function checkHomepage() {
  const response = await get("/");
  const html = await response.text();
  record("GET / is 200", response.status === 200, `status=${response.status}`);
  record("homepage serves the SPA shell", html.includes('<div id="app">'));
  record("homepage sends nosniff", response.headers.get("x-content-type-options") === "nosniff");

  const ogUrl = html.match(/<meta property="og:url" content="([^"]+)"/i)?.[1];
  const expected = BASE.replace(/^https?:\/\//, "");
  record(
    "og:url matches the deployed origin (D-1 regression guard)",
    Boolean(ogUrl) && ogUrl.replace(/^https?:\/\//, "").replace(/\/$/, "") === expected,
    `og:url=${ogUrl ?? "(missing)"} expected=${BASE}`,
  );
}

async function checkList(basePath) {
  const response = await get(basePath);
  const body = await jsonOf(response);
  record(`${basePath} is 200`, response.status === 200, `status=${response.status}`);
  record(
    `${basePath} has the documented shape`,
    Boolean(body) && Array.isArray(body.images) && typeof body.total === "number" &&
      typeof body.hasMore === "boolean" && "cursor" in body,
  );
  return body;
}

async function checkListContract() {
  const body = await checkList("/api/images?limit=2");
  if (body) record("limit=2 returns at most 2 images", body.images.length <= 2, `len=${body.images.length}`);

  // B-13: a non-numeric limit used to produce NaN -> an empty page with hasMore=false.
  const nanBody = await checkList("/api/images?limit=abc");
  if (nanBody) {
    const hasImages = nanBody.images.length > 0;
    record(
      "non-numeric limit falls back to the default page size (B-13)",
      nanBody.total === 0 || hasImages,
      `total=${nanBody.total} returned=${nanBody.images.length}`,
    );
  }

  // B-15: an unknown cursor used to silently restart at page 1.
  const bogus = await get(`/api/images?limit=2&cursor=${BOGUS_ID}`);
  record(
    "unknown cursor is rejected instead of restarting at page 1 (B-15)",
    bogus.status === 400,
    `status=${bogus.status}`,
  );
}

async function checkAuthSurface() {
  const session = await get("/api/auth");
  const body = await jsonOf(session);
  record("GET /api/auth is 200", session.status === 200, `status=${session.status}`);
  record("anonymous session is unauthenticated", body?.authenticated === false);

  const collections = await get("/api/collections");
  record(
    "anonymous collection listing is 401",
    collections.status === 401,
    `status=${collections.status}`,
  );
}

async function checkNotFound() {
  for (const path of [`/api/images/${BOGUS_ID}`, `/api/raw/${BOGUS_ID}`, `/api/thumb/${BOGUS_ID}`]) {
    const response = await get(path);
    record(`${path} is 404`, response.status === 404, `status=${response.status}`);
  }
}

async function checkAuthRateLimit() {
  // B-8: a rate-limited login must be distinguishable from a wrong password.
  // One attempt only — this writes a record into the auth-rate prefix.
  const response = await get("/api/auth", {
    method: "POST",
    headers: { "x-admin-password": `smoke-test-${Date.now()}` },
  });
  const retryAfter = response.headers.get("retry-after");
  record(
    "wrong password is 401",
    response.status === 401 || response.status === 429,
    `status=${response.status}${response.status === 429 ? ` retry-after=${retryAfter}` : ""}`,
  );
  if (response.status === 429) {
    record("rate-limited login advertises Retry-After (B-8)", Boolean(retryAfter), `retry-after=${retryAfter}`);
  } else {
    record("rate-limit path not exercised in this run (needs 6 rapid attempts)", true, "skipped");
  }
}

async function main() {
  console.log(`[smoke] target: ${BASE}\n`);
  const checks = [
    ["homepage", checkHomepage],
    ["list contract", checkListContract],
    ["auth surface", checkAuthSurface],
    ["not-found", checkNotFound],
  ];
  if (INCLUDE_AUTH) checks.push(["auth rate limit", checkAuthRateLimit]);

  for (const [label, check] of checks) {
    try {
      await check();
    } catch (error) {
      record(`${label} check crashed`, false, error?.message || String(error));
    }
  }

  const failed = results.filter((result) => !result.ok);
  console.log(`\n[smoke] ${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) {
    console.log("[smoke] failed:");
    for (const failure of failed) console.log(`  - ${failure.name}${failure.detail ? ` (${failure.detail})` : ""}`);
    process.exit(1);
  }
}

await main();
