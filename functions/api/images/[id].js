import { isAdmin } from "../../_shared/auth.js";
import { canReadImage, createShareToken, hashShareToken, imageVisibility } from "../../_shared/access.js";
import { purgeImageCaches, thumbnailCacheVersion } from "../../_shared/cache.js";
import { projectImage } from "../../_shared/image-projection.js";
import { logError, logInfo, logWarn, requestIdOf } from "../../_shared/log.js";
import { INDEX_KEY, readIndex, settleIndexBuild, withIndexLock, writeIndex } from "../../_shared/meta-index.js";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });

const getMeta = async (env, id) => {
  const object = await env.IMAGE_BUCKET.get(`meta/${id}.json`);
  return object ? object.json() : null;
};

const withShare = (url, token) => {
  if (!token) return url;
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}share=${encodeURIComponent(token)}`;
};

export async function onRequestGet({ request, params, env }) {
  const meta = await getMeta(env, params.id);
  if (!meta) return json({ error: "Not found" }, 404);
  if (!(await canReadImage(request, env, meta))) {
    // D2: 带分享令牌来读却失败（过期/被 rotate/错误猜测）必须可观测，但只记 imageId，绝不记令牌。
    if (new URL(request.url).searchParams.has("share")) {
      logWarn("share_read_denied", { requestId: requestIdOf(request), imageId: params.id }, env);
    }
    return json({ error: "Not found" }, 404);
  }
  const share = new URL(request.url).searchParams.get("share") || "";
  if (share) {
    // D2: 分享读取只记 imageId —— 令牌本身是凭据，进日志等于泄漏。
    logInfo("share_read", { requestId: requestIdOf(request), imageId: params.id }, env);
  }
  const image = projectImage(meta);
  if (share) {
    image.thumbnailUrl = withShare(image.thumbnailUrl, share);
    image.largeUrl = withShare(image.largeUrl, share);
    image.rawUrl = withShare(image.rawUrl, share);
    image.pageUrl = withShare(image.pageUrl, share);
  }

  return json({ image });
}

export async function onRequestDelete({ request, params, env }) {
  if (!(await isAdmin(request, env))) return json({ error: "Unauthorized" }, 401);

  const meta = await getMeta(env, params.id);
  if (!meta) return json({ error: "Not found" }, 404);

  const cacheVersion = thumbnailCacheVersion(meta);

  await Promise.all([
    env.IMAGE_BUCKET.delete(meta.imageKey),
    meta.thumbnailKey ? env.IMAGE_BUCKET.delete(meta.thumbnailKey) : Promise.resolve(),
    env.IMAGE_BUCKET.delete(`meta/${params.id}.json`),
  ]);

  // 从聚合索引中移除（必须 await，否则索引写不进 R2）
  await withIndexLock(async () => {
    await settleIndexBuild();
    const items = await readIndex(env);
    if (!items) return;
    const next = items.filter((item) => item.id !== params.id);
    try {
      await writeIndex(env, next);
    } catch (error) {
      // 三件对象已删；索引写失败时直接失效索引，避免留下"列表可见但点击 404"的幽灵项。
      logError("index_write_fail", { requestId: requestIdOf(request), kind: "delete", imageId: params.id, error }, env);
      await env.IMAGE_BUCKET.delete(INDEX_KEY).catch(() => null);
      throw error;
    }
  });

  if (imageVisibility(meta) === "public") {
    await purgeImageCaches(request, params.id, { thumbnailVersion: cacheVersion, env });
  }

  return json({ ok: true });
}

export async function onRequestPatch({ request, params, env }) {
  if (!(await isAdmin(request, env))) return json({ error: "Unauthorized" }, 401);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Invalid JSON body" }, 400);
  /** @type {{ visibility?: string; hidden?: boolean; tags?: string[]; collectionIds?: string[] }} */
  const updates = {};
  if ("visibility" in body) {
    if (!["private", "public", "unlisted"].includes(body.visibility)) return json({ error: "Invalid visibility" }, 400);
    updates.visibility = body.visibility;
  }
  if ("hidden" in body) {
    if (typeof body.hidden !== "boolean") return json({ error: "Invalid hidden" }, 400);
    updates.hidden = body.hidden;
  }
  if ("share" in body && !["rotate", "revoke"].includes(body.share)) return json({ error: "Invalid share action" }, 400);
  if ("tags" in body) {
    const tags = normalizeTags(body.tags);
    if (!tags) return json({ error: "Tags must contain at most 20 items of 30 characters" }, 400);
    updates.tags = tags;
  }
  if ("collectionIds" in body) {
    const collectionIds = normalizeIds(body.collectionIds);
    if (!collectionIds) return json({ error: "Invalid collectionIds" }, 400);
    const collectionObject = await env.IMAGE_BUCKET.get("collections/_index.json");
    const collections = collectionObject ? await collectionObject.json() : [];
    const knownIds = new Set(Array.isArray(collections) ? collections.map((item) => item.id) : []);
    if (collectionIds.some((id) => !knownIds.has(id))) return json({ error: "Unknown collection" }, 400);
    const visibilities = new Set(collectionIds.map((id) => {
      const collection = collections.find((item) => item.id === id);
      return collection?.visibility === "public" ? "public" : "private";
    }));
    if (visibilities.size > 1) return json({ error: "Collection visibility conflict" }, 409);
    const collectionVisibility = visibilities.values().next().value;
    if (collectionVisibility && updates.visibility && updates.visibility !== collectionVisibility) {
      return json({ error: "Image visibility conflicts with collection" }, 409);
    }
    updates.collectionIds = collectionIds;
    if (collectionVisibility) updates.visibility = collectionVisibility;
  }
  if (!Object.keys(updates).length && !("share" in body)) return json({ error: "No supported fields" }, 400);

  const meta = await getMeta(env, params.id);
  if (!meta) return json({ error: "Not found" }, 404);
  const effectiveCollections = updates.collectionIds ?? (Array.isArray(meta.collectionIds) ? meta.collectionIds : []);
  if ("share" in body && effectiveCollections.length) {
    return json({ error: "Remove image from collections before sharing" }, 409);
  }
  if (updates.visibility === "unlisted" && body.share !== "rotate" && !meta.shareTokenHash) {
    return json({ error: "Use share rotate to enable unlisted visibility" }, 400);
  }
  if (updates.visibility && !("collectionIds" in updates) && effectiveCollections.length) {
    const collectionObject = await env.IMAGE_BUCKET.get("collections/_index.json");
    /** @type {Array<{ id?: string; visibility?: string }>} */
    const collections = collectionObject ? await collectionObject.json() : [];
    const visibilities = new Set(effectiveCollections.map((id) => {
      const collection = collections.find((item) => item.id === id);
      return collection?.visibility === "public" ? "public" : "private";
    }));
    if (visibilities.size !== 1 || !visibilities.has(updates.visibility)) {
      return json({ error: "Image visibility is controlled by its collections" }, 409);
    }
  }

  const previousVisibility = imageVisibility(meta);
  Object.assign(meta, updates);
  let shareToken = null;
  if (body.share === "rotate") {
    shareToken = createShareToken();
    meta.shareTokenHash = await hashShareToken(shareToken);
    meta.visibility = "unlisted";
  } else if (body.share === "revoke") {
    delete meta.shareTokenHash;
    meta.visibility = "private";
  } else if ("visibility" in updates && updates.visibility !== "unlisted") {
    delete meta.shareTokenHash;
  }
  // D2: 分享链接的签发与撤销是安全相关动作，必须可审计；令牌明文只在响应里返回一次，不进日志。
  if (body.share === "rotate" || body.share === "revoke") {
    logInfo(body.share === "rotate" ? "share_rotated" : "share_revoked", {
      requestId: requestIdOf(request),
      imageId: params.id,
    }, env);
  }
  await env.IMAGE_BUCKET.put(`meta/${params.id}.json`, JSON.stringify(meta), {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
  });

  // 更新聚合索引中对应 item（必须 await）
  await withIndexLock(async () => {
    await settleIndexBuild();
    const items = await readIndex(env);
    if (!items) return;
    const latestMeta = await getMeta(env, params.id);
    let nextItems = items;
    if (!latestMeta) {
      nextItems = items.filter((item) => item.id !== params.id);
      if (nextItems.length === items.length) return;
    } else {
      const idx = items.findIndex((item) => item.id === params.id);
      if (idx === -1) {
        // 索引缺这张图（漂移）：只跳过不会自愈，改成失效索引让下次 list 重建。
        await env.IMAGE_BUCKET.delete(INDEX_KEY).catch(() => null);
        return;
      }
      items[idx] = projectImage(latestMeta);
    }
    try {
      await writeIndex(env, nextItems);
    } catch (error) {
      logError("index_write_fail", {
        requestId: requestIdOf(request),
        kind: "patch",
        imageId: params.id,
        error,
      }, env);
      await env.IMAGE_BUCKET.delete(INDEX_KEY).catch(() => null);
      throw error;
    }
  });

  if (previousVisibility === "public" && imageVisibility(meta) !== "public") {
    await purgeImageCaches(request, meta.id, { thumbnailVersion: thumbnailCacheVersion(meta), env });
  }

  return json({ ok: true, ...(shareToken ? { shareToken } : {}), image: projectImage(meta) });
}

function normalizeTags(value) {
  if (!Array.isArray(value) || value.length > 100 || value.some((tag) => typeof tag !== "string")) return null;
  const tags = [];
  const seen = new Set();
  for (const entry of value) {
    const tag = entry.trim();
    if (Array.from(tag).length > 30) return null;
    const key = tag.toLocaleLowerCase();
    if (!tag || Array.from(tag).length > 30 || seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  return tags.length <= 20 ? tags : null;
}

function normalizeIds(value) {
  if (!Array.isArray(value) || value.length > 100 || value.some((id) => typeof id !== "string")) return null;
  const ids = [...new Set(value.map((id) => id.trim()))];
  return ids.every((id) => id && id.length <= 64) ? ids : null;
}
