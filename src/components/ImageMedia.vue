<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, shallowRef, useTemplateRef, watch } from "vue";
import type { ImageItem } from "../types";
import { useImagesStore } from "../stores/images";
import { loadAuthenticatedThumbnail, releaseAuthenticatedThumbnails } from "../utils/gallery-loading";

const props = defineProps<{
  image: ImageItem;
  className: string;
  source?: "thumb" | "raw";
}>();
const store = useImagesStore();
const mediaElement = useTemplateRef<HTMLElement>("mediaElement");
const canLoadProtected = shallowRef(false);
let visibilityObserver: IntersectionObserver | null = null;

const src = computed(() => (
  props.source === "raw"
    ? props.image.rawUrl
    : props.image.thumbnailUrl || props.image.rawUrl
));
const resolvedSrc = shallowRef<string>();

function armProtectedObserver() {
  visibilityObserver?.disconnect();
  canLoadProtected.value = false;
  if (!("IntersectionObserver" in window) || !mediaElement.value) {
    canLoadProtected.value = true;
    return;
  }
  visibilityObserver = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    canLoadProtected.value = true;
    visibilityObserver?.disconnect();
  }, { rootMargin: "240px 0px" });
  visibilityObserver.observe(mediaElement.value);
}

/** After LRU revoke or a broken load, re-gate on intersection so scroll-back can fetch again. */
async function onImageError() {
  resolvedSrc.value = undefined;
  if (props.image.demo) return;
  const url = src.value || "";
  if (props.image.visibility === "public" || url.includes("share=")) return;
  // Drop a stale field if the browser rejected a blob that the registry already released.
  if (props.image.authenticatedThumbnailUrl) {
    releaseAuthenticatedThumbnails([props.image]);
  }
  // Wait for the placeholder to remount so the IntersectionObserver attaches to the live node.
  await nextTick();
  armProtectedObserver();
}

onMounted(() => {
  armProtectedObserver();
});

onUnmounted(() => visibilityObserver?.disconnect());

watch(
  [src, () => props.image.visibility, () => store.adminToken, canLoadProtected],
  async ([url, visibility, token, canLoad], _previous, onCleanup) => {
    if (props.image.demo) return;
    if (visibility === "public" || url.includes("share=")) {
      releaseAuthenticatedThumbnails([props.image]);
      resolvedSrc.value = url;
      return;
    }
    resolvedSrc.value = undefined;
    if (!token || !canLoad) return;
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    try {
      resolvedSrc.value = await loadAuthenticatedThumbnail(props.image, url, token, controller.signal);
    } catch {
      // Aborted requests are expected when masonry items are recycled.
    }
  },
  { immediate: true },
);

const demoStyle = computed(() => ({
  "--photo-bg": props.image.color || "linear-gradient(135deg, #d9c6a3, #687b68)",
  "--ratio": props.image.ratio || "4 / 3",
}));

const imageWidth = computed(() => props.image.width || 1200);
const imageHeight = computed(() => props.image.height || 900);
const mediaStyle = computed(() => ({ aspectRatio: `${imageWidth.value} / ${imageHeight.value}` }));
</script>

<template>
  <div v-if="image.demo" ref="mediaElement" :class="className" :style="demoStyle"></div>
  <div v-else-if="!resolvedSrc" ref="mediaElement" :class="className" :style="mediaStyle" aria-hidden="true"></div>
  <img
    v-else
    ref="mediaElement"
    :class="className"
    :src="resolvedSrc"
    :alt="image.name"
    :width="imageWidth"
    :height="imageHeight"
    :style="mediaStyle"
    loading="lazy"
    decoding="async"
    @error="onImageError"
  >
</template>
