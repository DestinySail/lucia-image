import { onUnmounted, shallowRef } from "vue";
import { useClipboard } from "@vueuse/core";
import PhotoSwipeLightbox from "photoswipe/lightbox";
import "photoswipe/style.css";
import { useToast } from "./useToast";
import { formatSize } from "../utils/format";
import { buildLinks } from "../utils/links";

const EMPTY_IMAGE = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";

export function usePhotoSwipeGallery(
  gallery: string,
  onClose?: () => void,
  onChange?: (id: string, protectedImage: boolean) => void,
) {
  const lightbox = shallowRef<PhotoSwipeLightbox | null>(null);
  const { toast } = useToast();
  const { copy } = useClipboard({ legacy: true });
  let activeLinks: HTMLAnchorElement[] = [];

  function allLinks() {
    return Array.from(document.querySelectorAll<HTMLAnchorElement>(`${gallery} a[data-image-id]`));
  }

  function orderedLinks() {
    return allLinks()
      .filter((link) => link.dataset.pswpWidth)
      .sort((a, b) => {
        const aRect = a.getBoundingClientRect();
        const bRect = b.getBoundingClientRect();
        const top = aRect.top - bRect.top;
        return Math.abs(top) > 8 ? top : aRect.left - bRect.left;
      });
  }

  function thumbnailSource(link: HTMLAnchorElement) {
    const thumbnail = link.querySelector("img");
    return thumbnail?.currentSrc || thumbnail?.src || "";
  }

  function protectedThumbnailSource(link: HTMLAnchorElement) {
    const src = thumbnailSource(link);
    return src.startsWith("blob:") || src.startsWith("data:") ? src : EMPTY_IMAGE;
  }

  function isProtected(link: HTMLAnchorElement) {
    return link.dataset.shareable !== "true";
  }

  function linkToItemData(link: HTMLAnchorElement) {
    const thumbnail = thumbnailSource(link);
    const protectedImage = isProtected(link);
    const src = protectedImage ? protectedThumbnailSource(link) : (link.dataset.pswpSrc || link.href);
    return {
      element: link,
      src,
      srcset: protectedImage ? undefined : link.dataset.pswpSrcset,
      width: Number(link.dataset.pswpWidth) || 0,
      height: Number(link.dataset.pswpHeight) || 0,
      w: Number(link.dataset.pswpWidth) || 0,
      h: Number(link.dataset.pswpHeight) || 0,
      msrc: protectedImage ? src : (thumbnail || undefined),
      alt: link.querySelector("img")?.getAttribute("alt") || "",
      type: link.dataset.pswpType,
      thumbCropped: Boolean(link.dataset.pswpCropped || link.dataset.cropped),
    };
  }

  function visualDataSource(links: HTMLAnchorElement[]) {
    const galleryElement = document.querySelector<HTMLElement>(gallery);
    return galleryElement ? { gallery: galleryElement, items: links } : undefined;
  }

  function currentLink() {
    const pswp = lightbox.value?.pswp as { currIndex?: number } | undefined;
    return activeLinks[pswp?.currIndex ?? 0] ?? null;
  }

  function currentRawUrl() {
    const link = currentLink();
    return link?.dataset.shareable === "true" ? (link.dataset.rawUrl || link.href) : "";
  }

  function currentImageName() {
    return currentLink()?.dataset.imageName || currentLink()?.dataset.downloadName || "";
  }

  async function copyUrl(url?: string) {
    if (!url) return;
    await copy(url);
  }

  function copyFormatAndToast(key: "url" | "html" | "markdown" | "bbcode") {
    const raw = currentRawUrl();
    if (!raw) {
      toast("私密图片没有公开链接");
      return;
    }
    const name = currentImageName();
    const formats = buildLinks(raw, name);
    const messages: Record<string, string> = {
      url: "已复制 URL 链接",
      html: "已复制 HTML 链接",
      markdown: "已复制 Markdown 链接",
      bbcode: "已复制 BBCode 链接",
    };
    copy(formats[key]).then(() => toast(messages[key]));
  }

  function downloadCurrentImage() {
    const link = currentLink();
    if (!link) return;
    const currentSrc = lightbox.value?.pswp?.currSlide?.content.data.src;
    const rawUrl = isProtected(link)
      ? (typeof currentSrc === "string" && currentSrc !== protectedThumbnailSource(link) ? currentSrc : "")
      : (link.dataset.rawUrl || link.dataset.pswpSrc || link.href);
    if (isProtected(link) && !rawUrl) {
      toast("原图正在加载");
      return;
    }
    if (!rawUrl) return;

    const anchor = document.createElement("a");
    anchor.href = rawUrl;
    anchor.download = link?.dataset.downloadName || "";
    anchor.rel = "noopener";
    anchor.click();
  }

  function registerToolbarActions() {
    const pswp = lightbox.value?.pswp;
    pswp?.ui?.registerElement({
      name: "copy-share",
      ariaLabel: "复制原图链接",
      order: 8,
      isButton: true,
      html: '<span class="pswp-action-label">分享</span>',
      onClick: async () => {
        const url = currentRawUrl();
        if (!url) {
          toast("私密图片没有公开链接");
          return;
        }
        await copyUrl(url);
        toast("已复制原图链接");
      },
    });
    pswp?.ui?.registerElement({
      name: "download-original",
      ariaLabel: "下载原图",
      order: 10,
      isButton: true,
      html: '<span class="pswp-action-label">下载</span>',
      onClick: downloadCurrentImage,
    });
    pswp?.ui?.registerElement({
      name: "copy-url-format",
      ariaLabel: "复制 URL 链接",
      order: 11,
      isButton: true,
      html: '<span class="pswp-action-label">URL</span>',
      onClick: () => copyFormatAndToast("url"),
    });
    pswp?.ui?.registerElement({
      name: "copy-html-format",
      ariaLabel: "复制 HTML 链接",
      order: 12,
      isButton: true,
      html: '<span class="pswp-action-label">HTML</span>',
      onClick: () => copyFormatAndToast("html"),
    });
    pswp?.ui?.registerElement({
      name: "copy-md-format",
      ariaLabel: "复制 Markdown 链接",
      order: 13,
      isButton: true,
      html: '<span class="pswp-action-label">MD</span>',
      onClick: () => copyFormatAndToast("markdown"),
    });
    pswp?.ui?.registerElement({
      name: "copy-bbcode-format",
      ariaLabel: "复制 BBCode 链接",
      order: 14,
      isButton: true,
      html: '<span class="pswp-action-label">BBC</span>',
      onClick: () => copyFormatAndToast("bbcode"),
    });
    pswp?.ui?.registerElement({
      name: "image-caption",
      appendTo: "root",
      onInit: (el, pswpInstance) => {
        el.className = "pswp__image-caption";
        const update = () => {
          const link = activeLinks[pswpInstance.currIndex] ?? null;
          if (!link) {
            el.textContent = "";
            el.hidden = true;
            return;
          }
          const name = link.dataset.imageName || link.dataset.downloadName || "";
          const origW = Number(link.dataset.originalWidth) || 0;
          const origH = Number(link.dataset.originalHeight) || 0;
          const size = Number(link.dataset.imageSize) || 0;
          const tags = link.dataset.imageTags || "";
          const text = [
            name,
            origW && origH ? `${origW}×${origH}` : "",
            size > 0 ? formatSize(size) : "",
            tags,
          ].filter(Boolean).join(" · ");
          el.textContent = text;
          el.hidden = !text;
        };
        pswpInstance.on("change", update);
        update();
      },
    });
  }

  function init() {
    destroy();
    lightbox.value = new PhotoSwipeLightbox({
      gallery,
      children: "a[data-pswp-width]",
      pswpModule: () => import("photoswipe"),
      wheelToZoom: true,
      preload: [0, 1],
    });
    lightbox.value.addFilter("clickedIndex", (clickedIndex, event) => {
      const clickedLink = (event.target as Element | null)?.closest<HTMLAnchorElement>("a[data-pswp-width]");
      if (!clickedLink) return clickedIndex;
      activeLinks = orderedLinks();
      const index = activeLinks.findIndex((link) => link === clickedLink);
      return index >= 0 ? index : clickedIndex;
    });
    lightbox.value.addFilter("itemData", (itemData, index) => {
      const link = activeLinks[index];
      return link ? linkToItemData(link) : itemData;
    });
    lightbox.value.on("change", () => {
      const link = currentLink();
      if (link && isProtected(link)) resetProtectedSource(link);
      const id = link?.dataset.imageId;
      if (id) onChange?.(id, isProtected(link));
    });
    lightbox.value.on("close", () => {
      onClose?.();
    });
    lightbox.value.on("destroy", () => {
      activeLinks = [];
    });
    lightbox.value.on("uiRegister", registerToolbarActions);
    lightbox.value.init();
  }

  function openById(id: string) {
    const links = orderedLinks();
    const index = links.findIndex((link) => link.dataset.imageId === id);
    if (index < 0) return;
    activeLinks = links;
    lightbox.value?.loadAndOpen(index, visualDataSource(links));
  }

  function replaceCurrentSource(id: string, src: string) {
    const link = currentLink();
    const content = lightbox.value?.pswp?.currSlide?.content;
    if (!link || link.dataset.imageId !== id || !isProtected(link) || !content) return false;
    content.data.src = src;
    delete content.data.srcset;
    if (content.element instanceof HTMLImageElement) {
      content.element.removeAttribute("srcset");
      content.element.src = src;
    }
    return true;
  }

  function resetProtectedSource(link: HTMLAnchorElement) {
    if (!isProtected(link)) return;
    const index = activeLinks.indexOf(link);
    if (index < 0) return;
    const content = lightbox.value?.pswp?.contentLoader.getContentByIndex(index);
    if (!content) return;
    const src = protectedThumbnailSource(link);
    content.data.src = src;
    delete content.data.srcset;
    if (content.element instanceof HTMLImageElement) content.element.src = src;
  }

  function destroy() {
    lightbox.value?.destroy();
    lightbox.value = null;
    activeLinks = [];
  }

  onUnmounted(destroy);

  return { init, openById, replaceCurrentSource };
}
