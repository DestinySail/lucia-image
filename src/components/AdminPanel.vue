<script setup lang="ts">
import { computed, onMounted, onUnmounted, shallowRef } from "vue";
import { Trash2Icon, UploadCloudIcon, CheckCircleIcon, XCircleIcon, ImageIcon } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { useImagesStore } from "../stores/images";
import { formatSize } from "../utils/format";
import ImageMedia from "./ImageMedia.vue";
import CopyLinks from "./CopyLinks.vue";
import BrandTitle from "./BrandTitle.vue";
import ConfirmActionDialog from "./ConfirmActionDialog.vue";
import type { ImageItem } from "../types";

const store = useImagesStore();
const dragging = shallowRef(false);
const cardRef = shallowRef<HTMLElement | null>(null);
const glowX = shallowRef(50);
const glowY = shallowRef(50);
const urlInput = shallowRef("");
const deleteTarget = shallowRef<ImageItem | null>(null);
const deletePending = shallowRef(false);
const deleteError = shallowRef("");

function updateGlow(event: MouseEvent) {
  const card = cardRef.value;
  if (!card) return;
  const rect = card.getBoundingClientRect();
  glowX.value = ((event.clientX - rect.left) / rect.width) * 100;
  glowY.value = ((event.clientY - rect.top) / rect.height) * 100;
}

function upload(files: FileList | null) {
  if (files) store.uploadFiles([...files]);
}

function dropFiles(event: DragEvent) {
  dragging.value = false;
  upload(event.dataTransfer?.files || null);
}

function deleteImage(image: ImageItem) {
  deleteError.value = "";
  deleteTarget.value = image;
}

async function confirmDelete() {
  if (!deleteTarget.value || deletePending.value) return;
  deletePending.value = true;
  try {
    if (await store.deleteImage(deleteTarget.value.id)) deleteTarget.value = null;
    else deleteError.value = store.message;
  } finally {
    deletePending.value = false;
  }
}

function handleUrlSubmit() {
  const text = urlInput.value.trim();
  if (!text) return;
  store.uploadUrls(text.split("\n"));
  urlInput.value = "";
}

// 粘贴上传
function handlePaste(event: ClipboardEvent) {
  if ((event.target as HTMLElement)?.tagName === "INPUT" || (event.target as HTMLElement)?.tagName === "TEXTAREA") return;
  const files = event.clipboardData?.files;
  if (files?.length) {
    store.uploadFiles([...files]);
    return;
  }
  // 检测粘贴的文本中是否包含图片链接
  const text = event.clipboardData?.getData("text/plain") || "";
  const urls = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("http"));
  if (urls.length) {
    urlInput.value = urls.join("\n");
  }
}

onMounted(() => document.addEventListener("paste", handlePaste));
onUnmounted(() => document.removeEventListener("paste", handlePaste));

// 统计
const successCount = computed(() => store.sessionImages.length);
const failedCount = computed(() => store.uploadProgressItems.filter((i) => i.status === "error").length);
const totalCount = computed(() => successCount.value + failedCount.value);
</script>

<template>
  <section class="cfbed-admin">
    <!-- Logo 标题区域 -->
    <div class="cfbed-logo-area">
      <BrandTitle as="h1" size="md" />
    </div>

    <!-- 上传卡片 -->
    <div class="cfbed-upload-wrapper">
      <div ref="cardRef" class="cfbed-upload-card" :class="{ 'is-dragging': dragging, 'is-uploading': store.uploading }" @mousemove="updateGlow">
        <div
          class="cfbed-glow"
          :style="{ left: `${glowX}%`, top: `${glowY}%` }"
          aria-hidden="true"
        />

        <!-- URL 转存区 -->
        <div class="cfbed-url-zone">
          <textarea
            v-model.trim="urlInput"
            class="cfbed-url-input"
            placeholder="粘贴图片链接，每行一个&#10;例如：https://pbs.twimg.com/media/xxx.jpg"
            rows="3"
            @keydown.enter.exact.prevent="handleUrlSubmit"
          />
          <Button
            variant="default"
            size="sm"
            type="button"
            class="cfbed-url-btn"
            :disabled="!urlInput || store.uploading"
            @click="handleUrlSubmit"
          >
            转存
          </Button>
        </div>

        <label
          class="cfbed-drop-zone"
          @dragenter.prevent="dragging = true"
          @dragover.prevent="dragging = true"
          @dragleave.prevent="dragging = false"
          @drop.prevent="dropFiles"
        >
          <input
            id="image-upload"
            name="images"
            type="file"
            accept="image/*"
            multiple
            @change="upload(($event.target as HTMLInputElement).files)"
          />
          <UploadCloudIcon class="cfbed-upload-icon" aria-hidden="true" />
          <div class="cfbed-upload-text">
            <em>拖拽</em> <em>点击</em> 或 <em>Ctrl + V</em> 粘贴上传
          </div>
        </label>
      </div>
    </div>

    <!-- 统计行 -->
    <div v-if="totalCount > 0" class="cfbed-stats">
      <span class="cfbed-stat cfbed-stat-success"><CheckCircleIcon class="size-4" /> {{ successCount }}</span>
      <span v-if="failedCount > 0" class="cfbed-stat cfbed-stat-error"><XCircleIcon class="size-4" /> {{ failedCount }}</span>
      <span class="cfbed-stat cfbed-stat-total"><ImageIcon class="size-4" /> {{ totalCount }}</span>
    </div>

    <!-- 上传进度 -->
    <div v-if="store.uploadProgressItems.length" class="cfbed-progress-section" aria-live="polite">
      <div v-for="item in store.uploadProgressItems" :key="item.id" class="cfbed-progress-item">
        <div class="cfbed-progress-meta">
          <span class="cfbed-progress-name">{{ item.name }}</span>
          <span class="cfbed-progress-pct" :class="{ done: item.status === 'done', error: item.status === 'error', tagging: item.status === 'tagging' }">
            {{ item.status === "done" ? "完成" : item.status === "error" ? "失败" : item.status === "tagging" ? "生成标签中..." : `${item.progress}%` }}
          </span>
        </div>
        <div class="cfbed-progress-bar" :class="{ success: item.status === 'done', exception: item.status === 'error', tagging: item.status === 'tagging' }">
          <div class="cfbed-progress-fill" :class="{ done: item.status === 'done', error: item.status === 'error', tagging: item.status === 'tagging' }" :style="{ width: item.status === 'error' || item.status === 'tagging' ? '100%' : `${item.progress}%` }" />
        </div>
        <small v-if="item.error" class="cfbed-progress-err">{{ item.error }}</small>
      </div>
    </div>

    <div v-if="store.uploading || store.hasRetryableUploads" class="flex shrink-0 items-center justify-center gap-2">
      <Button v-if="store.uploading" variant="outline" size="sm" type="button" @click="store.cancelUpload()">取消上传</Button>
      <Button v-if="!store.uploading && store.hasRetryableUploads" variant="outline" size="sm" type="button" @click="store.retryFailedUploads()">重试失败项</Button>
    </div>

    <!-- 历史记录 -->
    <div v-if="store.sessionImages.length" class="cfbed-history">
      <div class="cfbed-history-header">
        <div class="cfbed-history-title">
          <h2>历史记录</h2>
          <span class="cfbed-history-count">共 {{ store.sessionImages.length }} 条</span>
        </div>
        <Button variant="outline" size="sm" type="button" @click="store.clearSessionHistory()">清空</Button>
      </div>

      <div class="cfbed-file-list">
        <div v-for="image in [...store.sessionImages].reverse()" :key="image.id" class="cfbed-file-item">
          <div class="cfbed-file-thumb">
            <ImageMedia :image="image" class-name="cfbed-thumb-img" />
          </div>
          <div class="cfbed-file-body">
            <div class="cfbed-file-name">{{ image.name }}</div>
            <small class="cfbed-file-meta">{{ image.width || "?" }} × {{ image.height || "?" }} · {{ formatSize(image.size) }}</small>
            <CopyLinks :image="image" />
          </div>
          <div class="cfbed-file-actions">
            <Button variant="destructive" size="icon-xs" type="button" @click="deleteImage(image)">
              <Trash2Icon class="size-3.5" />
            </Button>
          </div>
        </div>
      </div>
    </div>

    <!-- 空态 -->
    <p v-if="!store.sessionImages.length && !store.uploadProgressItems.length" class="cfbed-empty">暂无上传记录，拖放图片或 Ctrl+V 粘贴开始上传。</p>
  </section>

  <ConfirmActionDialog
    :open="deleteTarget !== null"
    title="删除这张图片？"
    :description="`“${deleteTarget?.name || ''}”及其缩略图会被永久删除。`"
    :pending="deletePending"
    :error="deleteError"
    @update:open="deleteTarget = $event ? deleteTarget : null"
    @confirm="confirmDelete"
  />
</template>
