import { imageVisibility } from "../_shared/access.js";

const DEFAULT_DESCRIPTION = "个人免费图床 · AI 智能标签 · 瀑布流浏览";

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildDescription(meta) {
  const parts = [];
  const width = Number(meta.width);
  const height = Number(meta.height);
  if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
    parts.push(`${width}×${height}`);
  }
  const tags = Array.isArray(meta.tags)
    ? meta.tags.filter((tag) => typeof tag === "string" && tag.trim()).slice(0, 5).map((tag) => tag.trim())
    : [];
  if (tags.length) parts.push(tags.join(" · "));
  return parts.length ? parts.join(" · ") : DEFAULT_DESCRIPTION;
}

export async function onRequestGet({ env, params, request }) {
  const assetResponse = await env.ASSETS.fetch(new Request(new URL("/index.html", request.url)));
  if (!assetResponse.ok || typeof env.IMAGE_BUCKET?.get !== "function") return assetResponse;

  let meta;
  try {
    const object = await env.IMAGE_BUCKET.get(`meta/${params.id}.json`);
    if (!object) return assetResponse;
    meta = await object.json();
  } catch {
    return assetResponse;
  }
  if (!meta || typeof meta !== "object" || typeof meta.id !== "string" || !meta.id) return assetResponse;
  if (imageVisibility(meta) !== "public") return assetResponse;

  const origin = new URL(request.url).origin;
  const encodedId = encodeURIComponent(meta.id);
  const escapedTitle = escapeHtml(`${meta.name || "图片"} - Lucia Image`);
  const escapedDescription = escapeHtml(buildDescription(meta));
  const escapedPageUrl = escapeHtml(`${origin}/i/${encodedId}`);
  const escapedImageUrl = escapeHtml(`${origin}/api/large/${encodedId}`);

  let html = await assetResponse.text();
  html = html
    .replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${escapedTitle}</title>`)
    .replace(/<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i, () => `<meta property="og:title" content="${escapedTitle}">`)
    .replace(/<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i, () => `<meta property="og:description" content="${escapedDescription}">`)
    .replace(/<meta\s+property="og:url"\s+content="[^"]*"\s*\/?>/i, () => `<meta property="og:url" content="${escapedPageUrl}">`)
    .replace(
      /<\/head>/i,
      () => `    <meta property="og:image" content="${escapedImageUrl}">\n    <meta name="twitter:card" content="summary_large_image">\n  </head>`,
    );

  const headers = new Headers(assetResponse.headers);
  headers.set("content-type", "text/html; charset=utf-8");
  headers.delete("content-length");
  return new Response(html, { status: assetResponse.status, headers });
}
