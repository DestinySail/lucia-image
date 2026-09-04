// ponytail: 聚合索引模块。所有图片元数据缓存在 meta/_index.json，list 接口只需 1 次 R2 GET。
// 上限：几千张图以内完全没问题，超过 1 万张考虑换 D1。
import { isImageIndex, projectImage } from "./image-projection.js";

const INDEX_KEY = "meta/_index.json";

// ponytail: 防止同一 isolate 内并发 list 时重复全量扫 meta。
let buildPromise = null;

export async function readIndex(env) {
  try {
    const obj = await env.IMAGE_BUCKET.get(INDEX_KEY);
    if (!obj) return null;
    const data = await obj.json();
    return isImageIndex(data) ? data : null;
  } catch {
    return null;
  }
}

export async function writeIndex(env, items) {
  // ponytail: R2 没有 CAS；个人单管理员写入用 last-write-wins，并发写成为需求时迁到 Durable Object / D1。
  return env.IMAGE_BUCKET.put(INDEX_KEY, JSON.stringify(items), {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
  });
}

/**
 * Incrementally patch one index entry. Returns true when the index was updated.
 * Missing index / missing id → false (caller may delete INDEX_KEY to force rebuild).
 */
export async function patchIndexItem(env, id, patch) {
  if (!id || !patch || typeof patch !== "object") return false;
  const items = await readIndex(env);
  if (!items) return false;
  const idx = items.findIndex((item) => item.id === id);
  if (idx === -1) return false;
  Object.assign(items[idx], patch);
  await writeIndex(env, items);
  return true;
}

/** 列出全部 meta 对象 key（分页），排除聚合索引本身。 */
export async function listMetaKeys(env) {
  const keys = [];
  let cursor;
  do {
    const listed = await env.IMAGE_BUCKET.list({
      prefix: "meta/",
      limit: 1000,
      ...(cursor ? { cursor } : {}),
    });
    for (const object of listed.objects) {
      if (object.key !== INDEX_KEY && object.key.endsWith(".json")) {
        keys.push(object.key);
      }
    }
    cursor = listed.truncated ? listed.cursor : null;
  } while (cursor);
  return keys;
}

/**
 * 从独立 meta 文件重建索引并 **await 写入** R2。
 * 必须 await：Pages Function 返回后会掐掉未绑定 waitUntil 的后台 Promise，
 * 否则 meta/_index.json 永远写不进去，每次 list 都会全量扫 R2。
 */
export async function rebuildIndex(env) {
  if (buildPromise) return buildPromise;

  buildPromise = (async () => {
    const keys = await listMetaKeys(env);
    // ponytail: 分批 GET，避免一次并发 200+ 打爆 R2；每批 40 在冷启动下通常 <2s。
    const batchSize = 40;
    const items = [];
    for (let i = 0; i < keys.length; i += batchSize) {
      const batch = keys.slice(i, i + batchSize);
      const part = await Promise.all(
        batch.map(async (key) => {
          try {
            const metaObject = await env.IMAGE_BUCKET.get(key);
            const meta = metaObject ? await metaObject.json() : null;
            return meta ? projectImage(meta) : null;
          } catch {
            return null;
          }
        }),
      );
      for (const item of part) if (item) items.push(item);
    }

    items.sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime());
    await writeIndex(env, items);
    return items;
  })();

  try {
    return await buildPromise;
  } finally {
    buildPromise = null;
  }
}

export { INDEX_KEY };
