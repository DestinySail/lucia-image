import { isAdmin } from "./auth.js";

const VISIBILITIES = new Set(["private", "public", "unlisted"]);

export function imageVisibility(meta) {
  return VISIBILITIES.has(meta?.visibility) ? meta.visibility : "private";
}

export async function canReadImage(request, env, meta) {
  const visibility = imageVisibility(meta);
  if (visibility === "public" || await isAdmin(request, env)) return true;
  const token = new URL(request.url).searchParams.get("share") || "";
  return visibility === "unlisted" && typeof meta?.shareTokenHash === "string" && verifyShareToken(token, meta.shareTokenHash);
}

export function createShareToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function hashShareToken(token) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function verifyShareToken(token, expectedHash) {
  if (!/^[a-f0-9]{64}$/.test(token) || !/^[a-f0-9]{64}$/.test(expectedHash)) return false;
  const actual = await hashShareToken(token);
  let difference = 0;
  for (let index = 0; index < actual.length; index += 1) {
    difference |= actual.charCodeAt(index) ^ expectedHash.charCodeAt(index);
  }
  return difference === 0;
}
