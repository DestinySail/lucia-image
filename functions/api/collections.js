import { isAdmin } from "../_shared/auth.js";
import { purgeImageCaches, thumbnailCacheVersion } from "../_shared/cache.js";
import { logError, logInfo, logWarn, requestIdOf } from "../_shared/log.js";
import { INDEX_KEY, listMetaKeys, readIndex, settleIndexBuild, withIndexLock, writeIndex } from "../_shared/meta-index.js";

const KEY = "collections/_index.json";
/** 成员 meta 的读写分批并发度：串行扫描上千张图必然撞到 Worker 的墙钟/CPU 上限。 */
const MEMBER_BATCH_SIZE = 20;
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  },
});

async function readCollections(env) {
  const object = await env.IMAGE_BUCKET.get(KEY);
  if (!object) return [];
  const data = await object.json();
  return Array.isArray(data)
    ? data.map((item) => ({ ...item, visibility: collectionVisibility(item) }))
    : [];
}

async function writeCollections(env, collections) {
  await env.IMAGE_BUCKET.put(KEY, JSON.stringify(collections), {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
  });
}

async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function normalizeName(value) {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name && Array.from(name).length <= 60 ? name : null;
}

function collectionVisibility(value) {
  return value?.visibility === "public" ? "public" : "private";
}

function normalizeVisibility(value) {
  return ["private", "public"].includes(value) ? value : null;
}

function hasName(collections, name, exceptId) {
  const key = name.toLocaleLowerCase();
  return collections.some((item) => item.id !== exceptId && item.name.toLocaleLowerCase() === key);
}

async function putMeta(env, key, meta) {
  await env.IMAGE_BUCKET.put(key, JSON.stringify(meta), {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
  });
}

/**
 * 读出真正属于该合集的成员。分批并发（每批 MEMBER_BATCH_SIZE 条）。
 * 索引可用时先用它做一次 O(1) 预筛，只有索引缺失/未收录时才真的去读 meta。
 */
async function readCollectionMembers(env, collectionId, items) {
  const metaKeys = items ? items.map((entry) => `meta/${entry.id}.json`) : await listMetaKeys(env);
  const itemsByKey = new Map((items || []).map((entry) => [`meta/${entry.id}.json`, entry]));
  const members = [];
  for (let index = 0; index < metaKeys.length; index += MEMBER_BATCH_SIZE) {
    const batch = metaKeys.slice(index, index + MEMBER_BATCH_SIZE);
    const loaded = await Promise.all(batch.map(async (key) => {
      const item = itemsByKey.get(key) || null;
      if (item && !item.collectionIds?.includes(collectionId)) return null;
      const object = await env.IMAGE_BUCKET.get(key);
      if (!object) return null;
      const meta = await object.json();
      return meta?.collectionIds?.includes(collectionId) ? { key, meta, item } : null;
    }));
    for (const member of loaded) if (member) members.push(member);
  }
  return members;
}

export async function onRequestGet({ request, env }) {
  if (!(await isAdmin(request, env))) return json({ error: "Unauthorized" }, 401);
  return json({ collections: await readCollections(env) });
}

export async function onRequestPost({ request, env }) {
  if (!(await isAdmin(request, env))) return json({ error: "Unauthorized" }, 401);
  const body = await readBody(request);
  const name = normalizeName(body?.name);
  const visibility = normalizeVisibility(body?.visibility);
  if (!name || !visibility) return json({ error: "Invalid collection" }, 400);
  const collections = await readCollections(env);
  if (hasName(collections, name)) return json({ error: "Collection already exists" }, 409);
  const collection = { id: crypto.randomUUID(), name, visibility, createdAt: new Date().toISOString() };
  await writeCollections(env, [...collections, collection]);
  return json({ collection }, 201);
}

export async function onRequestPatch({ request, env }) {
  if (!(await isAdmin(request, env))) return json({ error: "Unauthorized" }, 401);
  const body = await readBody(request);
  if (typeof body?.id !== "string") return json({ error: "Invalid collection" }, 400);
  const collections = await readCollections(env);
  const collection = collections.find((item) => item.id === body.id);
  if (!collection) return json({ error: "Not found" }, 404);
  const name = "name" in body ? normalizeName(body.name) : collection.name;
  const visibility = "visibility" in body ? normalizeVisibility(body.visibility) : collection.visibility;
  if (!name || !visibility) return json({ error: "Invalid collection" }, 400);
  if (hasName(collections, name, body.id)) return json({ error: "Collection already exists" }, 409);

  const visibilityChanged = visibility !== collection.visibility;
  // 重试必须能收敛：intent 落盘后 collection.visibility 已等于目标值，
  // 只靠"可见性变了"来触发级联会让失败过的成员永远停在旧值。
  // 因此把"级联未完成"记进 intent（cascadePending），全部成员写成功后再清除。
  const needsCascade = visibilityChanged || collection.cascadePending === true;
  const items = needsCascade ? await readIndex(env) : null;
  const members = needsCascade ? await readCollectionMembers(env, collection.id, items) : [];

  // 冲突检查必须在任何写入之前完成：合集可见性约束成员可见性是不可逆的语义。
  for (const { meta } of members) {
    const otherCollections = collections.filter((entry) => entry.id !== collection.id && meta.collectionIds.includes(entry.id));
    if (otherCollections.some((entry) => entry.visibility !== visibility)) {
      return json({ error: "Collection visibility conflicts with another collection" }, 409);
    }
  }

  // 1) 先落盘 intent：合集索引记住目标可见性（以及"级联未完成"标记）。成员写是
  //    "按目标值幂等覆盖"，所以任一成员失败后重新发同一个 PATCH 就能续做并最终收敛。
  const nextCollections = collections.map((entry) => (entry.id === body.id
    ? { ...entry, name, visibility, ...(needsCascade ? { cascadePending: true } : {}) }
    : entry));
  await writeCollections(env, nextCollections);
  const updatedCollection = nextCollections.find((entry) => entry.id === body.id);

  // 2) 再幂等覆盖成员 meta。
  const failed = [];
  const updatedVisibilityById = new Map();
  let updated = 0;
  for (let index = 0; index < members.length; index += MEMBER_BATCH_SIZE) {
    const batch = members.slice(index, index + MEMBER_BATCH_SIZE);
    const results = await Promise.allSettled(batch.map(async ({ key, meta }) => {
      const wasPublic = meta.visibility === "public";
      meta.visibility = visibility;
      delete meta.shareTokenHash;
      // 先落盘再记录已更新映射：写失败时索引绝不能"谎报"这张图已经改好，
      // 否则后续重试会被索引预筛跳过，永远修不回来。
      await putMeta(env, key, meta);
      updatedVisibilityById.set(meta.id, visibility);
      if (wasPublic && visibility !== "public") {
        await purgeImageCaches(request, meta.id, { thumbnailVersion: thumbnailCacheVersion(meta), env });
      }
    }));
    results.forEach((result, offset) => {
      if (result.status === "fulfilled") {
        updated += 1;
        return;
      }
      const member = batch[offset];
      failed.push({ key: member.key, error: String(result.reason?.message || result.reason) });
    });
  }

  const applyVisibilityToIndex = async () => {
    await withIndexLock(async () => {
      await settleIndexBuild();
      const latestItems = await readIndex(env);
      if (!latestItems) return;
      for (const entry of latestItems) {
        if (updatedVisibilityById.has(entry.id)) {
          entry.visibility = updatedVisibilityById.get(entry.id);
        }
      }
      await writeIndex(env, latestItems);
    });
  };

  if (failed.length) {
    // 不能静默成功：public → private 的部分失败会让本该私密化的图仍对匿名可见。
    logError("collection_cascade_partial_fail", {
      requestId: requestIdOf(request),
      collectionId: body.id,
      targetVisibility: visibility,
      updated,
      failed: failed.map((entry) => entry.key),
    }, env);
    for (const entry of failed) {
      logWarn("collection_member_write_failed", {
        requestId: requestIdOf(request),
        kind: "cascade",
        key: entry.key,
        error: entry.error,
      }, env);
    }
    if (updatedVisibilityById.size) {
      // 已成功的成员仍然写回索引；失败项等下次重建时由合集可见性自愈修正。
      try {
        await applyVisibilityToIndex();
      } catch (error) {
        logError("index_write_fail", { requestId: requestIdOf(request), kind: "collection_cascade", error }, env);
        await env.IMAGE_BUCKET.delete(INDEX_KEY).catch(() => null);
      }
    }
    return json({
      error: "Collection visibility partially applied",
      collection: updatedCollection,
      updated,
      failed,
    }, 500);
  }

  if (updatedVisibilityById.size) {
    try {
      await applyVisibilityToIndex();
    } catch (error) {
      logError("index_write_fail", { requestId: requestIdOf(request), kind: "collection_cascade", error }, env);
      await env.IMAGE_BUCKET.delete(INDEX_KEY).catch(() => null);
      throw error;
    }
  }

  if (needsCascade) {
    // 级联全部成功：清掉 intent 上的"未完成"标记，避免下次改名还重复扫描。
    const cleared = nextCollections.map((entry) => {
      if (entry.id !== body.id) return entry;
      const { cascadePending, ...rest } = entry;
      return rest;
    });
    await writeCollections(env, cleared);
    // D2: 可见性级联的规模（改了多少张）是排查"为什么某张图没变"的第一手信息。
    logInfo("collection_visibility_cascade", {
      requestId: requestIdOf(request),
      collectionId: body.id,
      visibility,
      members: members.length,
      updated,
    }, env);
    return json({ collection: cleared.find((entry) => entry.id === body.id), updated });
  }

  return json({ collection: updatedCollection, updated });
}

export async function onRequestDelete({ request, env }) {
  if (!(await isAdmin(request, env))) return json({ error: "Unauthorized" }, 401);
  const body = await readBody(request);
  if (typeof body?.id !== "string") return json({ error: "Invalid collection" }, 400);
  const collections = await readCollections(env);
  if (!collections.some((item) => item.id === body.id)) return json({ error: "Not found" }, 404);

  const items = await readIndex(env);
  const metaKeys = items ? items.map((entry) => `meta/${entry.id}.json`) : await listMetaKeys(env);
  // ponytail: 建一次 Map 复用；原来对每个 key 都做一次 O(n) 的 find，5,000 图时是 2,500 万次比较。
  const itemsByKey = new Map((items || []).map((entry) => [`meta/${entry.id}.json`, entry]));
  const failures = [];
  const updatedCollectionIdsById = new Map();
  for (let index = 0; index < metaKeys.length; index += MEMBER_BATCH_SIZE) {
    const batch = metaKeys.slice(index, index + MEMBER_BATCH_SIZE);
    const results = await Promise.allSettled(batch.map(async (key) => {
      const item = itemsByKey.get(key) || null;
      if (item && !item.collectionIds?.includes(body.id)) return;
      const object = await env.IMAGE_BUCKET.get(key);
      if (!object) return;
      const meta = await object.json();
      if (!meta?.collectionIds?.includes(body.id)) return;
      meta.collectionIds = (meta.collectionIds || []).filter((id) => id !== body.id);
      // 同上：先落盘再记录已更新映射，避免写失败后索引谎报"已清理"而让重试跳过这张图。
      await putMeta(env, key, meta);
      updatedCollectionIdsById.set(meta.id, meta.collectionIds);
    }));
    results.forEach((result, offset) => {
      if (result.status === "rejected") {
        failures.push({ key: batch[offset], error: String(result.reason?.message || result.reason) });
      }
    });
  }
  if (failures.length) {
    for (const entry of failures) {
      logWarn("collection_member_write_failed", {
        requestId: requestIdOf(request),
        kind: "delete",
        key: entry.key,
        error: entry.error,
      }, env);
    }
  }

  if (updatedCollectionIdsById.size) {
    try {
      await withIndexLock(async () => {
        await settleIndexBuild();
        const latestItems = await readIndex(env);
        if (!latestItems) return;
        for (const entry of latestItems) {
          if (updatedCollectionIdsById.has(entry.id)) {
            entry.collectionIds = (entry.collectionIds || []).filter((id) => id !== body.id);
          }
        }
        await writeIndex(env, latestItems);
      });
    } catch (error) {
      logError("index_write_fail", { requestId: requestIdOf(request), kind: "collection_delete", error }, env);
      await env.IMAGE_BUCKET.delete(INDEX_KEY).catch(() => null);
      throw error;
    }
  }

  if (failures.length) {
    // 保留合集本身：这样重发同一个 DELETE 就能续做未完成的成员清理（自愈而不是留悬空引用）。
    return json({ ok: false, error: "Collection removal incomplete", failed: failures }, 500);
  }

  await writeCollections(env, collections.filter((item) => item.id !== body.id));
  return json({ ok: true });
}
