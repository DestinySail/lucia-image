<script setup lang="ts">
import type { ImageItem } from "../types";
import { absoluteUrl, formatSize } from "../utils/format";
import ImageMedia from "./ImageMedia.vue";
import { useImagesStore } from "../stores/images";

const props = defineProps<{
  image: ImageItem;
}>();
const store = useImagesStore();

const emit = defineEmits<{
  close: [];
}>();

function copy(text: string) {
  navigator.clipboard.writeText(text);
}

async function downloadImage() {
  if (props.image.visibility === "public" || props.image.rawUrl.includes("share=")) {
    triggerDownload(props.image.rawUrl);
    return;
  }
  const response = await fetch(props.image.rawUrl, { headers: { "x-admin-token": store.adminToken } });
  if (!response.ok) return;
  const url = URL.createObjectURL(await response.blob());
  triggerDownload(url);
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function triggerDownload(url: string) {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = props.image.name;
  anchor.click();
}
</script>

<template>
  <section class="preview-card">
    <button class="detail-close" type="button" aria-label="关闭详情" @click="emit('close')">
      关闭
    </button>
    <div class="image-stage">
      <ImageMedia :image="image" class-name="selected-art" source="raw" />
    </div>
    <div class="image-info">
      <div>
        <h2 :id="`${image.id}-title`">{{ image.name }}</h2>
        <p>{{ image.width || "?" }} x {{ image.height || "?" }} · {{ formatSize(image.size) }}</p>
      </div>
      <div class="actions">
        <button v-if="image.visibility === 'public' || image.pageUrl.includes('share=')" class="button primary" type="button" @click="copy(absoluteUrl(image.pageUrl))">
          复制分享页
        </button>
        <button v-if="image.visibility === 'public' || image.rawUrl.includes('share=')" class="button" type="button" @click="copy(absoluteUrl(image.rawUrl))">
          复制原图链接
        </button>
        <button class="button" type="button" @click="downloadImage">下载原图</button>
      </div>
    </div>
  </section>
</template>
