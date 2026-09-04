import { generateTags } from "../../_shared/tags.js";
import { isAdmin } from "../../_shared/auth.js";
import { imageVisibility } from "../../_shared/access.js";
import { projectImage } from "../../_shared/image-projection.js";
import {
  INDEX_KEY,
  readIndex,
  writeIndex,
  rebuildIndex,
  patchIndexItem,
} from "../../_shared/meta-index.js";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });

const SUPPORTED_IMAGE_TYPES = new Set(["image/avif", "image/gif", "image/jpeg", "image/png", "image/webp"]);
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024;
const MAX_UPLOAD_BATCH = 3;

const extensionFor = (type) => ({
  "image/avif": "avif",
  "image/gif": "gif",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
})[type] || "img";

// ponytail: 聚合索引。list = 1 次 R2 GET；无索引时 rebuild 并 await 写入。
// 图片超过 1 万张时考虑换 D1。
async function getImageList(env) {
  let items = await readIndex(env);
  if (!items) items = await rebuildIndex(env);
  return items;
}

async function commitIndexItems(env, newItems) {
  let items = await readIndex(env);
  if (!items) {
    items = await rebuildIndex(env);
    // rebuild 已包含本批刚写入的 meta，无需再写一次索引。
  } else {
    const ids = new Set(newItems.map((item) => item.id));
    items = [...newItems, ...items.filter((entry) => !ids.has(entry.id))];
    await writeIndex(env, items);
  }
  return items;
}

export async function onRequestGet({ env, request }) {
  const url = new URL(request.url);
  const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "24"), 1), 100);
  const cursor = url.searchParams.get("cursor") || null;
  const search = (url.searchParams.get("search") || "").trim().toLocaleLowerCase();
  const collection = (url.searchParams.get("collection") || "").trim();
  const admin = await isAdmin(request, env);

  const items = await getImageList(env);

  const filtered = items.filter((item) =>
    (admin || imageVisibility(item) === "public") &&
    (!collection || item.collectionIds?.includes(collection)) &&
    (!search || item.name.toLocaleLowerCase().includes(search) ||
      item.tags?.some((tag) => tag.toLocaleLowerCase().includes(search))));

  const total = filtered.length;
  let startIndex = 0;
  if (cursor) {
    const cursorIndex = filtered.findIndex((item) => item.id === cursor);
    if (cursorIndex !== -1) startIndex = cursorIndex + 1;
  }

  const page = filtered.slice(startIndex, startIndex + limit);
  const hasMore = startIndex + limit < total;
  const nextCursor = hasMore && page.length ? page[page.length - 1].id : null;

  return json({ images: page, cursor: nextCursor, hasMore, total });
}

export async function onRequestPost({ request, env, waitUntil }) {
  if (!(await isAdmin(request, env))) return json({ error: "Unauthorized" }, 401);

  const form = await request.formData();
  const parsed = parseUploadEntries(form);
  if (parsed.error) return json({ error: parsed.error }, 400);

  const validation = await Promise.all(parsed.entries.map(validateUploadEntry));
  if (!parsed.batch && validation[0]) return json({ error: validation[0] }, 400);

  const settled = await Promise.all(parsed.entries.map(async (entry, index) => {
    if (validation[index]) {
      return { clientId: entry.clientId, error: validation[index], status: 400 };
    }
    try {
      const uploaded = await persistUpload(env, entry);
      return { clientId: entry.clientId, ...uploaded };
    } catch (e) {
      console.error(`[POST /api/images] R2 write failed (${entry.clientId}): ${e?.message || e}`);
      return { clientId: entry.clientId, error: "Upload failed", status: 500 };
    }
  }));

  const succeeded = settled.filter((result) => result.pub);
  if (succeeded.length) {
    try {
      await commitIndexItems(env, succeeded.map((result) => result.pub));
    } catch (e) {
      console.error(`[POST /api/images] commitIndex failed: ${e?.message || e}`);
      // Meta is the source of truth; the next GET rebuilds an invalidated index.
      await env.IMAGE_BUCKET.delete(INDEX_KEY).catch(() => null);
    }

    if (waitUntil) {
      const tagged = succeeded.filter((result) => result.thumbnailBytes);
      if (tagged.length) {
        // Index patches are sequential because R2 has no compare-and-swap.
        waitUntil((async () => {
          for (const result of tagged) {
            await fillTagsInBackground({
              env,
              metaKey: result.metaKey,
              meta: result.meta,
              thumbnailBytes: result.thumbnailBytes,
              thumbnailType: result.thumbnailType,
            });
          }
        })());
      }
    }
  }

  if (!parsed.batch) {
    const result = settled[0];
    if (!result.pub) return json({ error: result.error }, result.status);
    return json({ image: result.pub, tagsWarning: result.tagsWarning }, 201);
  }

  const images = succeeded.map((result) => ({
    clientId: result.clientId,
    image: result.pub,
    tagsWarning: result.tagsWarning,
  }));
  const errors = settled
    .filter((result) => !result.pub)
    .map((result) => ({ clientId: result.clientId, error: result.error }));
  const status = images.length ? 201 : settled.some((result) => result.status === 500) ? 500 : 400;
  return json({ images, errors }, status);
}

function parseUploadEntries(form) {
  const manifestValue = form.get("manifest");
  if (manifestValue === null) {
    return {
      batch: false,
      entries: [{
        clientId: "legacy",
        file: form.get("image"),
        thumbnail: form.get("thumbnail"),
        width: Number(form.get("width")) || null,
        height: Number(form.get("height")) || null,
      }],
    };
  }
  if (typeof manifestValue !== "string") return { error: "Invalid upload manifest" };

  let manifest;
  try {
    manifest = JSON.parse(manifestValue);
  } catch {
    return { error: "Invalid upload manifest" };
  }
  if (!Array.isArray(manifest) || !manifest.length || manifest.length > MAX_UPLOAD_BATCH) {
    return { error: `Upload batch must contain 1-${MAX_UPLOAD_BATCH} images` };
  }

  const clientIds = new Set();
  const entries = [];
  for (let index = 0; index < manifest.length; index += 1) {
    const item = manifest[index];
    const clientId = typeof item?.clientId === "string" ? item.clientId.trim() : "";
    if (!clientId || clientId.length > 128 || clientIds.has(clientId)) {
      return { error: "Invalid upload client id" };
    }
    clientIds.add(clientId);
    entries.push({
      clientId,
      file: form.get(`image-${index}`),
      thumbnail: form.get(`thumbnail-${index}`),
      width: Number(item.width) || null,
      height: Number(item.height) || null,
    });
  }
  return { batch: true, entries };
}

async function validateUploadEntry({ file, thumbnail }) {
  if (!(file instanceof File)) return "Missing image";
  if (!SUPPORTED_IMAGE_TYPES.has(file.type)) return "Unsupported image type";
  if (!file.size || file.size > MAX_IMAGE_BYTES) return "Image must be 25MB or smaller";
  if (!(await hasValidImageSignature(file))) return "Invalid image content";
  if (thumbnail && !(thumbnail instanceof File)) return "Invalid thumbnail";
  if (thumbnail instanceof File &&
      (thumbnail.type !== "image/jpeg" || !thumbnail.size || thumbnail.size > MAX_THUMBNAIL_BYTES)) {
    return "Invalid thumbnail";
  }
  if (thumbnail instanceof File && !(await hasValidImageSignature(thumbnail))) return "Invalid thumbnail";
  return null;
}

async function persistUpload(env, entry) {
  const { file, thumbnail, width, height } = entry;
  const id = crypto.randomUUID();
  const storageName = `${id}.${extensionFor(file.type)}`;
  const imageKey = `images/${id}/${storageName}`;
  const thumbnailKey = thumbnail instanceof File ? `thumbs/${id}/${id}.jpg` : null;
  const thumbnailBytes = thumbnail instanceof File ? await thumbnail.arrayBuffer() : null;
  const tagsWarning = thumbnailBytes ? null : "未收到缩略图，跳过 AI 标签生成。";
  const meta = {
    id,
    name: file.name || storageName,
    imageKey,
    thumbnailKey,
    size: file.size,
    thumbnailSize: thumbnail instanceof File ? thumbnail.size : null,
    width,
    height,
    contentType: file.type,
    thumbnailContentType: thumbnail instanceof File ? thumbnail.type : null,
    tags: [],
    collectionIds: [],
    visibility: "private",
    hidden: false,
    uploadedAt: new Date().toISOString(),
  };
  const metaKey = `meta/${id}.json`;

  try {
    const writes = await Promise.allSettled([
      env.IMAGE_BUCKET.put(imageKey, file.stream(), {
        httpMetadata: { contentType: file.type },
      }),
      thumbnailBytes
        ? env.IMAGE_BUCKET.put(thumbnailKey, thumbnailBytes, {
            httpMetadata: { contentType: thumbnail.type },
          })
        : Promise.resolve(),
    ]);
    const failedWrite = writes.find((result) => result.status === "rejected");
    if (failedWrite) throw failedWrite.reason;
    await env.IMAGE_BUCKET.put(metaKey, JSON.stringify(meta), {
      httpMetadata: { contentType: "application/json; charset=utf-8" },
    });
  } catch (error) {
    await Promise.allSettled([
      env.IMAGE_BUCKET.delete(imageKey),
      thumbnailKey ? env.IMAGE_BUCKET.delete(thumbnailKey) : Promise.resolve(),
      env.IMAGE_BUCKET.delete(metaKey),
    ]);
    throw error;
  }

  return {
    pub: projectImage(meta),
    meta,
    metaKey,
    tagsWarning,
    thumbnailBytes,
    thumbnailType: thumbnail instanceof File ? thumbnail.type : null,
  };
}

async function fillTagsInBackground({ env, metaKey, meta, thumbnailBytes, thumbnailType }) {
  try {
    const tags = await generateTags(env, thumbnailBytes, thumbnailType);
    if (!tags.length) return;

    const latestObject = await env.IMAGE_BUCKET.get(metaKey);
    const latest = latestObject ? await latestObject.json() : null;
    if (!latest || latest.id !== meta.id) return;

    latest.tags = tags;
    await env.IMAGE_BUCKET.put(metaKey, JSON.stringify(latest), {
      httpMetadata: { contentType: "application/json; charset=utf-8" },
    });

    try {
      const patched = await patchIndexItem(env, meta.id, { tags });
      if (!patched) await env.IMAGE_BUCKET.delete(INDEX_KEY).catch(() => null);
    } catch (e) {
      console.error(`[POST /api/images] patchIndex after tags failed: ${e?.message || e}`);
      await env.IMAGE_BUCKET.delete(INDEX_KEY).catch(() => null);
    }
  } catch (e) {
    console.error(`[POST /api/images] generateTags failed: ${e?.message || e}`);
  }
}

async function hasValidImageSignature(file) {
  const bytes = new Uint8Array(await file.slice(0, 256).arrayBuffer());
  const startsWith = (...signature) => signature.every((byte, index) => bytes[index] === byte);

  if (file.type === "image/jpeg") return startsWith(0xff, 0xd8, 0xff);
  if (file.type === "image/png") return startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  if (file.type === "image/gif") {
    const header = new TextDecoder().decode(bytes.slice(0, 6));
    return header === "GIF87a" || header === "GIF89a";
  }
  if (file.type === "image/webp") {
    return startsWith(0x52, 0x49, 0x46, 0x46) && new TextDecoder().decode(bytes.slice(8, 12)) === "WEBP";
  }
  if (file.type === "image/avif") {
    if (bytes.length < 12) return false;
    if (new TextDecoder().decode(bytes.slice(4, 8)) !== "ftyp") return false;
    const boxSize = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
    const end = Math.min(boxSize, bytes.length);
    // ponytail: 只检查 ftyp 前 256 字节；遇到超大或扩展 ftyp 时再引入完整 ISOBMFF 解析。
    for (let offset = 8; offset + 4 <= end; offset += offset === 8 ? 8 : 4) {
      const brand = new TextDecoder().decode(bytes.slice(offset, offset + 4));
      if (brand === "avif" || brand === "avis") return true;
    }
    return false;
  }
  return false;
}
