import type { ImageItem } from "../types";
import { absoluteUrl } from "./format";

export interface LinkFormats {
  url: string;
  html: string;
  markdown: string;
  bbcode: string;
}

export function buildLinks(rawUrl: string, name?: string): LinkFormats {
  const n = name || "image";
  return {
    url: rawUrl,
    html: `<img src="${rawUrl}" alt="${n}" width="100%" />`,
    markdown: `![${n}](${rawUrl})`,
    bbcode: `[img]${rawUrl}[/img]`,
  };
}

export function getLinkFormats(image: ImageItem): LinkFormats {
  return buildLinks(absoluteUrl(image.rawUrl), image.name);
}
