export async function onRequestGet({ env, request }) {
  return env.ASSETS.fetch(new Request(new URL("/index.html", request.url)));
}
