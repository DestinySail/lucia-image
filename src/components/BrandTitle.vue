<script setup lang="ts">
withDefaults(
  defineProps<{
    /** 根节点标签 */
    as?: string;
    /** sm: 顶栏 / md: 上传页 / lg: 欢迎页 intro */
    size?: "sm" | "md" | "lg";
  }>(),
  {
    as: "span",
    size: "md",
  },
);
</script>

<template>
  <component :is="as" class="cfbed-title" :class="`cfbed-title--${size}`">
    <span class="cfbed-crayon" aria-hidden="true">Lucia Image</span>
    <span class="cfbed-main">Lucia</span>
    <span class="cfbed-sub"> Image</span>
  </component>
</template>
