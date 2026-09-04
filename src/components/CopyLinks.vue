<script setup lang="ts">
import { CopyIcon } from "@lucide/vue";
import type { ImageItem } from "../types";
import { getLinkFormats } from "../utils/links";
import { useToast } from "../composables/useToast";

const props = defineProps<{
  image: ImageItem;
}>();

const { toast } = useToast();

const formats = [
  { label: "URL", key: "url" as const, msg: "已复制 URL 链接" },
  { label: "HTML", key: "html" as const, msg: "已复制 HTML 链接" },
  { label: "Markdown", key: "markdown" as const, msg: "已复制 Markdown 链接" },
  { label: "BBCode", key: "bbcode" as const, msg: "已复制 BBCode 链接" },
];

function copyFormat(text: string, message: string) {
  navigator.clipboard?.writeText(text).then(() => toast(message));
}
</script>

<template>
  <div class="copy-links">
    <div v-for="fmt in formats" :key="fmt.key" class="link-row">
      <span class="link-label">{{ fmt.label }}</span>
      <span class="link-text">{{ getLinkFormats(props.image)[fmt.key] }}</span>
      <button
        type="button"
        class="link-copy-btn"
        :aria-label="`复制 ${fmt.label} 链接`"
        @click="copyFormat(getLinkFormats(props.image)[fmt.key], fmt.msg)"
      >
        <CopyIcon class="size-3.5" />
      </button>
    </div>
  </div>
</template>
