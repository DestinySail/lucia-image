// one-shot: 从 R2 全量 meta 重建 meta/_index.json 并上传
// 用法:
//   CF_API_TOKEN=... CF_ACCOUNT_ID=... CF_R2_BUCKET=... node scripts/rebuild-r2-index.mjs [--out <path>]
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { imageVisibility } from "../functions/_shared/access.js";
import { projectImage } from "../functions/_shared/image-projection.js";

const INDEX_KEY = "meta/_index.json";
const INDEX_STAMP_KEY = "meta/_index.stamp.json";
const COLLECTIONS_KEY = "collections/_index.json";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function deriveCollectionVisibility(meta, visibilities) {
  if (!visibilities) return null;
  const ids = Array.isArray(meta.collectionIds) ? meta.collectionIds.filter((id) => typeof id === "string") : [];
  const known = ids.filter((id) => visibilities.has(id));
  if (!known.length) return null;
  return known.some((id) => visibilities.get(id) === "private") ? "private" : "public";
}

export async function rebuildR2Index({
  token,
  account,
  bucket,
  fetchImpl = fetch,
  outPath = null,
  batchSize = 25,
  maxRetries = 3,
  retryDelayMs = 200,
  log = console,
}) {
  const baseUrl = `https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/${bucket}/objects`;
  const authHeaders = { Authorization: `Bearer ${token}` };

  async function fetchWithRetry(url, init) {
    let lastError;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        const res = await fetchImpl(url, init);
        if (res.status !== 429 && res.status < 500) return res;
        lastError = new Error(`HTTP ${res.status} for ${url}`);
      } catch (error) {
        lastError = error;
      }
      if (attempt < maxRetries) await sleep(retryDelayMs * (2 ** attempt));
    }
    throw lastError;
  }

  async function listAllMetaKeys() {
    const keys = [];
    let cursor = "";
    for (;;) {
      const url = new URL(baseUrl);
      url.searchParams.set("prefix", "meta/");
      url.searchParams.set("per_page", "1000");
      if (cursor) url.searchParams.set("cursor", cursor);
      const res = await fetchWithRetry(url.toString(), { headers: authHeaders });
      if (!res.ok) throw new Error(`list meta/ ${res.status}`);
      const data = await res.json();
      if (!data.success) throw new Error(JSON.stringify(data.errors));
      for (const obj of data.result || []) {
        const key = String(obj.key);
        if (key !== INDEX_KEY && key !== INDEX_STAMP_KEY && key.endsWith(".json")) keys.push(key);
      }
      if (!data.result_info?.is_truncated) break;
      if (!data.result_info.cursor) {
        throw new Error("list meta/ truncated without cursor");
      }
      cursor = data.result_info.cursor;
    }
    return keys;
  }

  async function getObjectResponse(key) {
    const url = `${baseUrl}/${encodeURIComponent(key)}`;
    return fetchWithRetry(url, { headers: authHeaders });
  }

  async function getObject(key) {
    const res = await getObjectResponse(key);
    if (!res.ok) throw new Error(`get ${key} ${res.status}`);
    return res.json();
  }

  async function putObject(key, body) {
    const url = `${baseUrl}/${encodeURIComponent(key)}`;
    const res = await fetchWithRetry(url, {
      method: "PUT",
      headers: {
        ...authHeaders,
        "Content-Type": "application/json; charset=utf-8",
      },
      body,
    });
    if (!res.ok) throw new Error(`put ${key} ${res.status} ${await res.text()}`);
  }

  async function readCollectionVisibilities() {
    try {
      const res = await getObjectResponse(COLLECTIONS_KEY);
      if (res.status === 404) return new Map();
      if (!res.ok) {
        log.warn(`collections index read failed (${res.status}); keeping per-image visibility`);
        return null;
      }
      const data = await res.json();
      if (!Array.isArray(data)) {
        log.warn("collections index is not an array; keeping per-image visibility");
        return null;
      }
      const visibilities = new Map();
      for (const item of data) {
        if (typeof item?.id !== "string") continue;
        visibilities.set(item.id, item.visibility === "public" ? "public" : "private");
      }
      return visibilities;
    } catch (error) {
      log.warn("collections index read failed; keeping per-image visibility", error.message);
      return null;
    }
  }

  const keys = await listAllMetaKeys();
  log.log("meta keys", keys.length);
  const visibilities = await readCollectionVisibilities();

  const items = [];
  let healedCount = 0;
  for (let i = 0; i < keys.length; i += batchSize) {
    const chunk = keys.slice(i, i + batchSize);
    const part = await Promise.all(
      chunk.map(async (key) => {
        const meta = await getObject(key);
        if (!meta || typeof meta !== "object" || Array.isArray(meta) || typeof meta.id !== "string" || !meta.id) {
          throw new Error(`malformed metadata object: ${key}`);
        }
        const derived = deriveCollectionVisibility(meta, visibilities);
        if (derived && derived !== imageVisibility(meta)) {
          const healed = { ...meta, visibility: derived };
          delete healed.shareTokenHash;
          await putObject(key, JSON.stringify(healed));
          healedCount += 1;
          log.warn(`healed visibility for ${key}: ${imageVisibility(meta)} -> ${derived}`);
          return projectImage(healed);
        }
        return projectImage(meta);
      }),
    );
    items.push(...part);
    log.log(`fetched ${items.length}/${keys.length}`);
  }

  items.sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime());

  const json = JSON.stringify(items);
  if (outPath) {
    mkdirSync(dirname(resolve(outPath)), { recursive: true });
    writeFileSync(outPath, json);
  }
  await putObject(INDEX_KEY, json);
  const stamp = { count: items.length, builtAt: new Date().toISOString() };
  await putObject(INDEX_STAMP_KEY, JSON.stringify(stamp));
  log.log("uploaded", INDEX_KEY, "bytes", json.length, "items", items.length, "healed", healedCount);
  return { count: items.length, healedCount, bytes: json.length, stamp };
}

function parseOutArg(args) {
  let outPath = null;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--out") {
      if (!args[i + 1]) throw new Error("Missing path for --out");
      outPath = args[i + 1];
      i += 1;
    } else if (args[i].startsWith("--out=")) {
      outPath = args[i].slice("--out=".length);
      if (!outPath) throw new Error("Missing path for --out");
    } else {
      throw new Error(`Unknown argument: ${args[i]}`);
    }
  }
  return outPath;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const token = process.env.CF_API_TOKEN?.trim();
  const account = process.env.CF_ACCOUNT_ID?.trim();
  const bucket = process.env.CF_R2_BUCKET?.trim();
  if (!token || !account || !bucket) {
    console.error(
      [
        "Missing required environment variables.",
        "Set all of the following before running this script:",
        "  CF_API_TOKEN   Cloudflare API Token with R2 read/write permission",
        "  CF_ACCOUNT_ID  Cloudflare Account ID",
        "  CF_R2_BUCKET   R2 bucket name",
        "",
        "Example (PowerShell):",
        '  $env:CF_API_TOKEN="..."',
        '  $env:CF_ACCOUNT_ID="..."',
        '  $env:CF_R2_BUCKET="your-r2-bucket"',
        "  node scripts/rebuild-r2-index.mjs",
      ].join("\n"),
    );
    process.exit(1);
  }
  const outPath = parseOutArg(process.argv.slice(2));
  await rebuildR2Index({ token, account, bucket, outPath });
}
