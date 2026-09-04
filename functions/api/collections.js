import { isAdmin } from "../_shared/auth.js";
import { purgeImageCaches, thumbnailCacheVersion } from "../_shared/cache.js";
import { INDEX_KEY, readIndex, writeIndex, listMetaKeys } from "../_shared/meta-index.js";

const KEY = "collections/_index.json";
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
  await env.IMAGE_BUCKET.put(KEY, JSON.stringify([...collections, collection]), {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
  });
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

  if (visibility !== collection.visibility) {
    const items = await readIndex(env);
    const metaKeys = items ? items.map((item) => `meta/${item.id}.json`) : await listMetaKeys(env);
    const itemsByKey = new Map(items?.map((item) => [`meta/${item.id}.json`, item]) || []);
    const members = [];
    for (const key of metaKeys) {
      const item = itemsByKey.get(key);
      if (item && !item.collectionIds?.includes(collection.id)) continue;
      const object = await env.IMAGE_BUCKET.get(key);
      if (!object) continue;
      const meta = await object.json();
      if (!meta.collectionIds?.includes(collection.id)) continue;
      const otherCollections = collections.filter((entry) => entry.id !== collection.id && meta.collectionIds.includes(entry.id));
      if (otherCollections.some((entry) => entry.visibility !== visibility)) {
        return json({ error: "Collection visibility conflicts with another collection" }, 409);
      }
      members.push({ key, meta, item });
    }

    for (const { key, meta, item } of members) {
      const wasPublic = meta.visibility === "public";
      meta.visibility = visibility;
      delete meta.shareTokenHash;
      await env.IMAGE_BUCKET.put(key, JSON.stringify(meta), {
        httpMetadata: { contentType: "application/json; charset=utf-8" },
      });
      if (item) item.visibility = visibility;
      if (wasPublic && visibility !== "public") {
        await purgeImageCaches(request, meta.id, { thumbnailVersion: thumbnailCacheVersion(meta) });
      }
    }
    if (items) await writeIndex(env, items);
  }

  collection.name = name;
  collection.visibility = visibility;
  await env.IMAGE_BUCKET.put(KEY, JSON.stringify(collections), {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
  });
  return json({ collection });
}

export async function onRequestDelete({ request, env }) {
  if (!(await isAdmin(request, env))) return json({ error: "Unauthorized" }, 401);
  const body = await readBody(request);
  if (typeof body?.id !== "string") return json({ error: "Invalid collection" }, 400);
  const collections = await readCollections(env);
  if (!collections.some((item) => item.id === body.id)) return json({ error: "Not found" }, 404);

  const items = await readIndex(env);
  const metaKeys = items ? items.map((item) => `meta/${item.id}.json`) : await listMetaKeys(env);
  for (const key of metaKeys) {
      const item = items?.find((entry) => `meta/${entry.id}.json` === key);
      if (item && !item.collectionIds?.includes(body.id)) continue;
      const object = await env.IMAGE_BUCKET.get(key);
      if (!object) continue;
      const meta = await object.json();
      if (!meta.collectionIds?.includes(body.id)) continue;
      meta.collectionIds = (meta.collectionIds || []).filter((id) => id !== body.id);
      if (item) item.collectionIds = meta.collectionIds;
      await env.IMAGE_BUCKET.put(key, JSON.stringify(meta), {
        httpMetadata: { contentType: "application/json; charset=utf-8" },
      });
  }
  if (items) {
    try {
      await writeIndex(env, items);
    } catch (error) {
      await env.IMAGE_BUCKET.delete(INDEX_KEY).catch(() => null);
      throw error;
    }
  }

  await env.IMAGE_BUCKET.put(KEY, JSON.stringify(collections.filter((item) => item.id !== body.id)), {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
  });
  return json({ ok: true });
}
