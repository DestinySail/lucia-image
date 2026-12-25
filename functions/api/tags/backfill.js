import { imageVisibility } from "../../_shared/access.js";
import { isAdmin } from "../../_shared/auth.js";
import { logError, logInfo, logWarn, requestIdOf } from "../../_shared/log.js";
import { INDEX_KEY, listMetaKeys, patchIndexItem } from "../../_shared/meta-index.js";
import { generateTags } from "../../_shared/tags.js";

const MAX_TAG_INPUT_BYTES = 2 * 1024 * 1024;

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

  const requestId = requestIdOf(request);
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

    const reportedBytes = Number(image.size ?? meta.size ?? 0);
    if (!meta.thumbnailKey && reportedBytes > MAX_TAG_INPUT_BYTES) {
      logWarn("backfill_oversized_skipped", { requestId, key, bytes: reportedBytes }, env);
      skipped += 1;
      continue;
    }

    const inputBytes = await new Response(image.body).arrayBuffer();
    if (!meta.thumbnailKey && inputBytes.byteLength > MAX_TAG_INPUT_BYTES) {
      logWarn("backfill_oversized_skipped", { requestId, key, bytes: inputBytes.byteLength }, env);
      skipped += 1;
      continue;
    }

    // 基准快照：AI 调用可能持续数秒，期间管理员可能把图改成 private 并 rotate 分享链接。
    const acl = aclSnapshot(meta);

    let tags;
    try {
      tags = await generateTags(
        env,
        inputBytes,
        meta.thumbnailKey ? meta.thumbnailContentType : meta.contentType,
      );
    } catch (error) {
      logError("backfill_tag_failed", { requestId, key, error }, env);
      failed += 1;
      continue;
    }
    if (!tags.length) {
      failed += 1;
      continue;
    }

    // 只写 tags：写前重读最新 meta，绝不用陈旧快照整体覆写（否则会把已私密化的图复活为 public 并丢掉 shareTokenHash）。
    const latestObject = await env.IMAGE_BUCKET.get(key);
    const latest = latestObject ? await latestObject.json() : null;
    if (!latest) {
      failed += 1;
      continue;
    }
    if (!sameAcl(acl, aclSnapshot(latest))) {
      logWarn("backfill_acl_changed", {
        requestId,
        key,
        message: "metadata changed during tagging, skip writing tags",
      }, env);
      skipped += 1;
      continue;
    }
    if (Array.isArray(latest.tags) && latest.tags.length) {
      // 并发的另一个写者（例如上传后的后台补标签）已经写好标签了。
      skipped += 1;
      continue;
    }

    await env.IMAGE_BUCKET.put(key, JSON.stringify({ ...latest, tags }), {
      httpMetadata: { contentType: "application/json; charset=utf-8" },
    });

    try {
      const patched = await patchIndexItem(env, latest.id, { tags });
      if (!patched) {
        // No usable index entry; force rebuild on next list.
        indexPatchFailed = true;
      }
    } catch (error) {
      logError("backfill_index_patch_failed", { requestId, imageId: latest.id, error }, env);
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

  // D2: 每批一条汇总，配合 upload/tag 事件可以回答"补标签到底推进了多少"。
  logInfo("backfill_batch", {
    requestId,
    updated,
    skipped,
    failed,
    remaining,
    indexPatchFailed,
  }, env);

  return json({ updated, skipped, failed, remaining, cursor: remaining ? cursor : null });
}

/** 只有 ACL 相关字段决定"这份 meta 还能不能被补写 tags"；name/size/tags 等变化不影响判断。 */
function aclSnapshot(meta) {
  return {
    visibility: imageVisibility(meta),
    collectionIds: Array.isArray(meta?.collectionIds) ? meta.collectionIds.filter((id) => typeof id === "string") : [],
    hidden: meta?.hidden === true,
  };
}

function sameAcl(left, right) {
  return left.visibility === right.visibility &&
    left.hidden === right.hidden &&
    left.collectionIds.length === right.collectionIds.length &&
    left.collectionIds.every((id, index) => id === right.collectionIds[index]);
}
