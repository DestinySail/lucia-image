// one-shot: 从 R2 全量 meta 重建 meta/_index.json 并上传
// 用法:
//   CF_API_TOKEN=... CF_ACCOUNT_ID=... CF_R2_BUCKET=... node scripts/rebuild-r2-index.mjs
import { writeFileSync, mkdirSync } from "node:fs";
import { projectImage } from "../functions/_shared/image-projection.js";

const token = process.env.CF_API_TOKEN?.trim();
const account = process.env.CF_ACCOUNT_ID?.trim();
const bucket = process.env.CF_R2_BUCKET?.trim();
const INDEX_KEY = "meta/_index.json";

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

async function listAllMetaKeys() {
  const keys = [];
  let cursor = "";
  for (;;) {
    const url = new URL(
      `https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/${bucket}/objects`,
    );
    url.searchParams.set("prefix", "meta/");
    url.searchParams.set("per_page", "1000");
    if (cursor) url.searchParams.set("cursor", cursor);
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json();
    if (!data.success) throw new Error(JSON.stringify(data.errors));
    for (const obj of data.result || []) {
      if (obj.key !== INDEX_KEY && String(obj.key).endsWith(".json")) keys.push(obj.key);
    }
    if (!data.result_info?.is_truncated) break;
    cursor = data.result_info.cursor;
  }
  return keys;
}

async function getObject(key) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/${bucket}/objects/${encodeURIComponent(key)}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`get ${key} ${res.status}`);
  return res.json();
}

async function putObject(key, body) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/${bucket}/objects/${encodeURIComponent(key)}`;
  const res = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body,
  });
  if (!res.ok) throw new Error(`put ${key} ${res.status} ${await res.text()}`);
}

const keys = await listAllMetaKeys();
console.log("meta keys", keys.length);

const items = [];
const batchSize = 25;
for (let i = 0; i < keys.length; i += batchSize) {
  const chunk = keys.slice(i, i + batchSize);
  const part = await Promise.all(
    chunk.map(async (key) => {
      try {
        const meta = await getObject(key);
        return meta?.id ? projectImage(meta) : null;
      } catch (e) {
        console.warn("skip", key, e.message);
        return null;
      }
    }),
  );
  for (const item of part) if (item) items.push(item);
  process.stdout.write(`\rfetched ${items.length}/${keys.length}`);
}

items.sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime());
console.log("\nitems", items.length);

const json = JSON.stringify(items);
mkdirSync("work", { recursive: true });
writeFileSync("work/_index.json", json);
await putObject(INDEX_KEY, json);
console.log("uploaded", INDEX_KEY, "bytes", json.length);
