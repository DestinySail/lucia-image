import { authenticateAdmin, createAdminToken, isAdmin } from "../_shared/auth.js";
import { logInfo, logWarn, requestIdOf } from "../_shared/log.js";

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers,
    },
  });

export async function onRequestPost({ request, env }) {
  const requestId = requestIdOf(request);
  const startedAt = Date.now();
  const result = await authenticateAdmin(request, env);
  if (result.ok) {
    // D2: 只记"谁在什么时候登录成功"，绝不记密码、也不记签发出来的 token。
    logInfo("auth_login_ok", { requestId, ms: Date.now() - startedAt }, env);
    return json({ ok: true, token: await createAdminToken(env) });
  }
  // 429 只用于"真的被限流"，密码错与配置缺失仍是 401，避免客户端把 401 误当成"稍后重试"。
  if (result.reason === "rate-limited") {
    logWarn("auth_rate_limited", { requestId, retryAfterSeconds: 60 }, env);
    return json({ error: "Too many login attempts" }, 429, { "retry-after": "60" });
  }
  logWarn("auth_login_failed", { requestId, reason: result.reason }, env);
  return json({ error: "Unauthorized" }, 401);
}

export async function onRequestGet({ request, env }) {
  return json({ authenticated: await isAdmin(request, env) });
}

export async function onRequestDelete({ request }) {
  return json({ ok: true });
}
