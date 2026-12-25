import { generateTags } from "../../_shared/tags.js";
import { isAdmin } from "../../_shared/auth.js";
import { imageVisibility } from "../../_shared/access.js";
import { projectImage } from "../../_shared/image-projection.js";
import { logError, logInfo, requestIdOf } from "../../_shared/log.js";
import {
  INDEX_KEY,
  readIndex,
  writeIndex,
  rebuildIndex,
  collectIndexItems,
  settleIndexBuild,
  inspectIndexDrift,
  patchIndexItem,
  withIndexLock,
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
// 返回 null = 重建被中止（C1：有 meta 读不出来），调用方必须报不可用而不是返回一份缺页列表。
async function getImageList(env, requestId) {
  const items = await readIndex(env);
  if (items) return items;
  try {
    return await rebuildIndex(env);
  } catch (error) {
    logError("index_rebuild_failed", { requestId, message: "list index rebuild failed", error }, env);
    return null;
  }
}

// C2: commit 不复用 list 路径的在飞快照。
// ①先等那个更早开始的重建落盘（否则它可能在我们之后写回不含本批新图的快照）；
// ②索引失效时自己重新扫描（collectIndexItems 不共用 buildPromise）；
// ③无论走哪条分支，最后都必须 merge 本批 items 并 writeIndex —— 否则新图永久不在索引里。
async function commitIndexItems(env, newItems) {
  return withIndexLock(async () => {
    await settleIndexBuild();
    let items = await readIndex(env);
    if (!items) {
      items = await collectIndexItems(env);
      if (!items) throw new Error("index rebuild aborted while committing new images");
    }
    const ids = new Set(newItems.map((item) => item.id));
    items = [...newItems, ...items.filter((entry) => !ids.has(entry.id))];
    await writeIndex(env, items);
    return items;
  });
}

// C5: 只读漂移诊断。绝不触发重建 —— 诊断端点不应该顺手改写被诊断的对象。
// 漂移定义只有一份：`inspectIndexDrift`（_shared/meta-index.js），/api/health 共用。
async function verifyIndex(env, requestId) {
  const drift = await inspectIndexDrift(env);
  logInfo("index_verified", {
    requestId,
    ok: drift.ok,
    indexCount: drift.indexCount,
    metaCount: drift.metaCount,
    missing: drift.missing.length,
    extra: drift.extra.length,
  }, env);
  return json({
    ok: drift.ok,
    indexCount: drift.indexCount,
    metaCount: drift.metaCount,
    missing: drift.missing,
    extra: drift.extra,
    stamp: drift.stamp,
  });
}

const DEFAULT_PAGE_SIZE = 24;
const MAX_PAGE_SIZE = 100;

// parseInt("abc") 是 NaN，NaN 会让 slice(0, NaN) 返回空页 + hasMore:false（客户端以为到底了）。
const normalizeLimit = (value) => {
  const parsed = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(parsed)) return DEFAULT_PAGE_SIZE;
  return Math.min(Math.max(parsed, 1), MAX_PAGE_SIZE);
};

// 旧版索引条目没有 largeUrl 字段；在读路径补全，避免强制触发一次全量索引重建。
const withLargeUrl = (item) => (
  typeof item.largeUrl === "string" ? item : { ...item, largeUrl: `/api/large/${item.id}` }
);

export async function onRequestGet({ env, request }) {
  const url = new URL(request.url);
  const requestId = requestIdOf(request);
  const admin = await isAdmin(request, env);
  // C5: verify=1 只对管理员生效。匿名请求忽略该参数、按普通列表返回，
  // 不泄露"索引存在与否 / 漂移情况"这类存在性信息。
  if (admin && url.searchParams.get("verify") === "1") return verifyIndex(env, requestId);

  const limit = normalizeLimit(url.searchParams.get("limit"));
  const cursor = url.searchParams.get("cursor") || null;
  const search = (url.searchParams.get("search") || "").trim().toLocaleLowerCase();
  const collection = (url.searchParams.get("collection") || "").trim();

  const items = await getImageList(env, requestId);
  if (!items) return json({ error: "Image index unavailable" }, 503);

  const filtered = items.filter((item) =>
    (admin || imageVisibility(item) === "public") &&
    (!collection || item.collectionIds?.includes(collection)) &&
    (!search || String(item.name ?? "").toLocaleLowerCase().includes(search) ||
      item.tags?.some((tag) => String(tag).toLocaleLowerCase().includes(search))));

  const total = filtered.length;
  let startIndex = 0;
  if (cursor) {
    const cursorIndex = filtered.findIndex((item) => item.id === cursor);
    // 游标指向已不存在/已被过滤掉的图时不能静默回落第 1 页，否则客户端会重复插入首屏并一直 hasMore。
    if (cursorIndex === -1) return json({ error: "Invalid cursor" }, 400);
    startIndex = cursorIndex + 1;
  }

  const page = filtered.slice(startIndex, startIndex + limit).map(withLargeUrl);
  const hasMore = startIndex + limit < total;
  const nextCursor = hasMore && page.length ? page[page.length - 1].id : null;

  return json({ images: page, cursor: nextCursor, hasMore, total });
}

/**
 * @typedef {{
 *   clientId: string;
 *   pub: import("../../_shared/image-projection.js").ProjectedImage;
 *   meta: Record<string, any>;
 *   metaKey: string;
 *   tagsWarning: string | null;
 *   thumbnailBytes: ArrayBuffer | null;
 *   thumbnailType: string | null;
 * }} UploadSuccess
 * @typedef {{ clientId: string; error: string; status: number }} UploadFailure
 */

/**
 * @param {UploadSuccess | UploadFailure} result
 * @returns {result is UploadSuccess}
 */
const isUploadSuccess = (result) => "pub" in result;

function normalizeDimension(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : null;
}

function sanitizeFileName(name, fallback) {
  const cleaned = String(name ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  const truncated = Array.from(cleaned).slice(0, 200).join("");
  return truncated || fallback;
}

export async function onRequestPost({ request, env, waitUntil }) {
  if (!(await isAdmin(request, env))) return json({ error: "Unauthorized" }, 401);

  const contentLength = Number(request.headers.get("content-length"));
  const maxPayloadBytes = MAX_UPLOAD_BATCH * (MAX_IMAGE_BYTES + MAX_THUMBNAIL_BYTES) + 256 * 1024;
  if (Number.isFinite(contentLength) && contentLength > maxPayloadBytes) {
    return json({ error: "Payload too large" }, 413);
  }

  const requestId = requestIdOf(request);
  const startedAt = Date.now();
  const form = await request.formData();
  const parsed = parseUploadEntries(form);
  if (parsed.error) return json({ error: parsed.error }, 400);

  const validation = await Promise.all(parsed.entries.map(validateUploadEntry));
  if (!parsed.batch && validation[0]) return json({ error: validation[0] }, 400);

  /** @type {Array<UploadSuccess | UploadFailure>} */
  const settled = await Promise.all(parsed.entries.map(async (entry, index) => {
    if (validation[index]) {
      return { clientId: entry.clientId, error: validation[index], status: 400 };
    }
    const itemStartedAt = Date.now();
    try {
      const uploaded = await persistUpload(env, entry);
      // D2: 单张成功（含耗时），配合下面的 upload_batch 汇总形成"批次 → 单张"的可下钻链路。
      logInfo("upload_ok", {
        requestId,
        imageId: uploaded.pub.id,
        clientId: entry.clientId,
        bytes: uploaded.meta.size,
        hasThumbnail: uploaded.meta.thumbnailKey !== null,
        ms: Date.now() - itemStartedAt,
      }, env);
      return { clientId: entry.clientId, ...uploaded };
    } catch (error) {
      logError("upload_failed", {
        requestId,
        clientId: entry.clientId,
        message: "R2 write failed",
        error,
      }, env);
      return { clientId: entry.clientId, error: "Upload failed", status: 500 };
    }
  }));

  /** @type {UploadSuccess[]} */
  const succeeded = [];
  /** @type {UploadFailure[]} */
  const failed = [];
  for (const result of settled) {
    if (isUploadSuccess(result)) succeeded.push(result);
    else failed.push(result);
  }
  if (succeeded.length) {
    try {
      await commitIndexItems(env, succeeded.map((result) => result.pub));
    } catch (error) {
      logError("index_write_fail", {
        requestId,
        kind: "upload_commit",
        count: succeeded.length,
        error,
      }, env);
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
              requestId,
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

  // D2: 每批一条汇总（失败项也计数），便于按 requestId 统计成功率。
  logInfo("upload_batch", {
    requestId,
    batch: parsed.batch,
    requested: parsed.entries.length,
    succeeded: succeeded.length,
    failed: failed.length,
    ms: Date.now() - startedAt,
  }, env);

  if (!parsed.batch) {
    const result = settled[0];
    if (!isUploadSuccess(result)) return json({ error: result.error }, result.status);
    return json({ image: result.pub, tagsWarning: result.tagsWarning }, 201);
  }

  const images = succeeded.map((result) => ({
    clientId: result.clientId,
    image: result.pub,
    tagsWarning: result.tagsWarning,
  }));
  const errors = failed.map((result) => ({ clientId: result.clientId, error: result.error }));
  const status = images.length ? 201 : failed.some((result) => result.status === 500) ? 500 : 400;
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
        width: normalizeDimension(form.get("width")),
        height: normalizeDimension(form.get("height")),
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
    const clientId = typeof item?.clientId === "string" ? item.clientId : "";
    if (!/^[\w.:-]{1,128}$/.test(clientId) || clientIds.has(clientId)) {
      return { error: "Invalid upload client id" };
    }
    clientIds.add(clientId);
    entries.push({
      clientId,
      file: form.get(`image-${index}`),
      thumbnail: form.get(`thumbnail-${index}`),
      width: normalizeDimension(item.width),
      height: normalizeDimension(item.height),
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
      ((thumbnail.type !== "image/jpeg" && thumbnail.type !== "image/webp") ||
        !thumbnail.size || thumbnail.size > MAX_THUMBNAIL_BYTES)) {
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
  const thumbnailKey = thumbnail instanceof File
    ? `thumbs/${id}/${id}.${thumbnail.type === "image/webp" ? "webp" : "jpg"}`
    : null;
  const thumbnailBytes = thumbnail instanceof File ? await thumbnail.arrayBuffer() : null;
  const tagsWarning = thumbnailBytes ? null : "未收到缩略图，跳过 AI 标签生成。";
  const meta = {
    id,
    name: sanitizeFileName(file.name, storageName),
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

async function fillTagsInBackground({ env, requestId, metaKey, meta, thumbnailBytes, thumbnailType }) {
  const startedAt = Date.now();
  try {
    const tags = await generateTags(env, thumbnailBytes, thumbnailType);
    if (!tags.length) return;

    const latestObject = await env.IMAGE_BUCKET.get(metaKey);
    const latest = latestObject ? await latestObject.json() : null;
    if (!latest || latest.id !== meta.id) return;
    if (typeof env.IMAGE_BUCKET.head === "function" && !(await env.IMAGE_BUCKET.head(latest.imageKey))) return;

    latest.tags = tags;
    await env.IMAGE_BUCKET.put(metaKey, JSON.stringify(latest), {
      httpMetadata: { contentType: "application/json; charset=utf-8" },
    });

    try {
      const patched = await patchIndexItem(env, meta.id, { tags });
      if (!patched) await env.IMAGE_BUCKET.delete(INDEX_KEY).catch(() => null);
      // D2: 标签是异步产物，"标签到底产出了没有"线上只能靠这条事件判断。
      logInfo("tag_ok", {
        requestId,
        imageId: meta.id,
        tagCount: tags.length,
        indexed: patched,
        ms: Date.now() - startedAt,
      }, env);
    } catch (error) {
      logError("index_write_fail", { requestId, kind: "tag_patch", imageId: meta.id, error }, env);
      await env.IMAGE_BUCKET.delete(INDEX_KEY).catch(() => null);
    }
  } catch (error) {
    // 只记名字与消息（sanitizeValue 的 Error 分支），模型输出已经在 tags.js 里截断过。
    logError("tag_fail", {
      requestId,
      imageId: meta.id,
      ms: Date.now() - startedAt,
      error,
    }, env);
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
