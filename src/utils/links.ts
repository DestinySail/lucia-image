import type { ImageItem } from "../types";
import { absoluteUrl } from "./format.ts";

export interface LinkFormats {
  url: string;
  html: string;
  markdown: string;
  bbcode: string;
}

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeMarkdownAlt(value: string): string {
  return value
    .replace(/\r\n|\r|\n/g, " ")
    .replaceAll("\\", "\\\\")
    .replaceAll("[", "\\[")
    .replaceAll("]", "\\]");
}

function formatMarkdownUrl(url: string): string {
  if (!/[\s()<>]/.test(url)) return url;
  return `<${url.replace(/[<>]/g, encodeURIComponent).replace(/\r\n|\r|\n/g, encodeURIComponent)}>`;
}

export function buildLinks(rawUrl: string, name?: string): LinkFormats {
  const n = name || "image";
  return {
    url: rawUrl,
    html: `<img src="${escapeHtmlAttr(rawUrl)}" alt="${escapeHtmlAttr(n)}" width="100%" />`,
    markdown: `![${escapeMarkdownAlt(n)}](${formatMarkdownUrl(rawUrl)})`,
    bbcode: `[img]${rawUrl}[/img]`,
  };
}

export function getLinkFormats(image: ImageItem): LinkFormats {
  return buildLinks(absoluteUrl(image.rawUrl), image.name);
}
