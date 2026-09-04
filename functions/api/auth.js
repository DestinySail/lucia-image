import { authenticateAdmin, createAdminToken, isAdmin } from "../_shared/auth.js";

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
  const ok = await authenticateAdmin(request, env);
  if (!ok) return json({ error: "Unauthorized" }, 401);
  const token = await createAdminToken(env);
  return json({ ok: true, token });
}

export async function onRequestGet({ request, env }) {
  return json({ authenticated: await isAdmin(request, env) });
}

export async function onRequestDelete({ request }) {
  return json({ ok: true });
}
