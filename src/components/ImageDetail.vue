<script setup lang="ts">
import type { ImageItem } from "../types";
import { absoluteUrl, formatSize } from "../utils/format";
import ImageMedia from "./ImageMedia.vue";
import { useCopy } from "../composables/useCopy";
import { useImagesStore } from "../stores/images";

const props = defineProps<{
  image: ImageItem;
}>();
const store = useImagesStore();
const { copyText } = useCopy();

const emit = defineEmits<{
  close: [];
}>();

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
      <ImageMedia :image="image" class-name="selected-art" source="large" />
    </div>
    <div class="image-info">
      <div>
        <h2 :id="`${image.id}-title`">{{ image.name }}</h2>
        <p>{{ image.width || "?" }} x {{ image.height || "?" }} · {{ formatSize(image.size) }}</p>
      </div>
      <div class="actions">
        <button v-if="image.visibility === 'public' || image.pageUrl.includes('share=')" class="button primary" type="button" @click="copyText(absoluteUrl(image.pageUrl), '已复制分享页链接')">
          复制分享页
        </button>
        <button v-if="image.visibility === 'public' || image.rawUrl.includes('share=')" class="button" type="button" @click="copyText(absoluteUrl(image.rawUrl), '已复制原图链接')">
          复制原图链接
        </button>
        <button class="button" type="button" @click="downloadImage">下载原图</button>
      </div>
    </div>
  </section>
</template>
