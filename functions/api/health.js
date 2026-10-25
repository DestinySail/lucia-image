import { isAdmin } from "../_shared/auth.js";
import { logInfo, logWarn, requestIdOf } from "../_shared/log.js";
import { inspectIndexDrift } from "../_shared/meta-index.js";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });

/**
 * D3: `GET /api/health` — admin-only 的运行时健康检查。
 *
 * - 漂移定义与 `GET /api/images?verify=1` 共用 `inspectIndexDrift`（一份定义，两个消费方）。
 * - **只读**：绝不触发重建。诊断端点顺手改被诊断对象，等于毁掉自己的观测信号。
 * - 非 admin 一律 404 而不是 401：401 会告诉探测者"这里存在一个受保护端点"。
 * - `tagsMissing` 直接数索引条目（索引里带 tags），所以是准确值且零额外读放大；
 *   索引不存在时返回 `null` —— 宁可如实标注"测不出来"，也不报一个假的 0。
 */
export async function onRequestGet({ request, env }) {
  const requestId = requestIdOf(request);
  if (!(await isAdmin(request, env))) {
    logWarn("health_denied", { requestId }, env);
    return json({ error: "Not found" }, 404);
  }

  const startedAt = Date.now();
  const drift = await inspectIndexDrift(env);
  logInfo("health_checked", {
    requestId,
    ok: drift.ok,
    indexPresent: drift.indexPresent,
    indexCount: drift.indexCount,
    metaCount: drift.metaCount,
    missing: drift.missing.length,
    extra: drift.extra.length,
    tagsMissing: drift.tagsMissing,
    ms: Date.now() - startedAt,
  }, env);

  return json({
    ok: drift.ok,
    indexCount: drift.indexCount,
    metaCount: drift.metaCount,
    drift: { missing: drift.missing, extra: drift.extra },
    stamp: drift.stamp,
    tagsMissing: drift.tagsMissing,
    checkedAt: new Date().toISOString(),
  });
}
