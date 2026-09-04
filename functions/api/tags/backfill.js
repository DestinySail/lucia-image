import { isAdmin } from "../../_shared/auth.js";
import { INDEX_KEY, listMetaKeys, patchIndexItem } from "../../_shared/meta-index.js";
import { generateTags } from "../../_shared/tags.js";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });

export async function onRequestPost({ request, env }) {
  if (!(await isAdmin(request, env))) return json({ error: "Unauthorized" }, 401);

  const body = await request.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body.limit) || 5, 1), 10);
  const keys = await listMetaKeys(env);
  const requestedCursor = typeof body.cursor === "string" ? body.cursor : null;
  const cursorIndex = requestedCursor ? keys.indexOf(requestedCursor) : -1;
  const startIndex = cursorIndex >= 0 ? cursorIndex + 1 : 0;
  let updated = 0;
  let skipped = 0;
  let failed = 0;
  let remaining = false;
  let cursor = null;
  let indexPatchFailed = false;

  for (let index = startIndex; index < keys.length; index += 1) {
    const key = keys[index];
    cursor = key;
    const metaObject = await env.IMAGE_BUCKET.get(key);
    const meta = metaObject ? await metaObject.json() : null;
    if (!meta) {
      failed += 1;
      continue;
    }
    if (Array.isArray(meta.tags) && meta.tags.length) {
      skipped += 1;
      continue;
    }

    const image = await env.IMAGE_BUCKET.get(meta.thumbnailKey || meta.imageKey);
    if (!image) {
      failed += 1;
      continue;
    }

    let tags;
    try {
      tags = await generateTags(
        env,
        await new Response(image.body).arrayBuffer(),
        meta.thumbnailKey ? meta.thumbnailContentType : meta.contentType,
      );
    } catch (e) {
      console.error(`[POST /api/tags/backfill] ${key}: ${e?.message || e}`);
      failed += 1;
      continue;
    }
    if (!tags.length) {
      failed += 1;
      continue;
    }

    await env.IMAGE_BUCKET.put(key, JSON.stringify({ ...meta, tags }), {
      httpMetadata: { contentType: "application/json; charset=utf-8" },
    });

    try {
      const patched = await patchIndexItem(env, meta.id, { tags });
      if (!patched) {
        // No usable index entry; force rebuild on next list.
        indexPatchFailed = true;
      }
    } catch (e) {
      console.error(`[POST /api/tags/backfill] patchIndexItem ${meta.id}: ${e?.message || e}`);
      indexPatchFailed = true;
    }

    updated += 1;
    if (updated >= limit) {
      remaining = index + 1 < keys.length;
      break;
    }
  }

  if (indexPatchFailed) {
    await env.IMAGE_BUCKET.delete(INDEX_KEY).catch(() => null);
  }

  return json({ updated, skipped, failed, remaining, cursor: remaining ? cursor : null });
}
