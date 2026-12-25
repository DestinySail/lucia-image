<script setup lang="ts">
import { computed, onMounted, onUnmounted, shallowRef } from "vue";
import { MasonryWall } from "@yeger/vue-masonry-wall";
import { CheckIcon, EyeIcon, EyeOffIcon, Globe2Icon, LinkIcon, LockIcon, Trash2Icon } from "@lucide/vue";
import type { ImageCollection, ImageItem } from "../types";
import { absoluteUrl } from "../utils/format";
import ImageMedia from "./ImageMedia.vue";

const props = withDefaults(defineProps<{
  images: ImageItem[];
  collections?: ImageCollection[];
  selectedId?: string;
  compact?: boolean;
  canDelete?: boolean;
  managing?: boolean;
  selectedIds?: string[];
  showVisibility?: boolean;
  scrollContainer?: HTMLElement | null;
}>(), {
  collections: () => [],
});

const emit = defineEmits<{
  selectImage: [id: string];
  selectTag: [tag: string];
  deleteImage: [image: ImageItem];
  toggleHidden: [id: string, hidden: boolean];
  toggleSelection: [id: string];
  layoutComplete: [];
}>();

const viewportWidth = shallowRef(typeof window === "undefined" ? 1440 : window.innerWidth);

const columnCount = computed(() => {
  if (viewportWidth.value <= 500) return 2;
  if (props.compact) return 2;
  if (viewportWidth.value <= 700) return 2;
  if (viewportWidth.value <= 1100) return 3;
  if (viewportWidth.value <= 1400) return 4;
  return 5;
});

const columnWidth = computed(() => {
  // ponytail: 两列 + 18px gap + 40px padding，保证 320px 小屏也能放下
  if (viewportWidth.value <= 500) return (viewportWidth.value - 58) / 2;
  if (viewportWidth.value <= 700) return 220;
  if (viewportWidth.value <= 1100) return 240;
  if (viewportWidth.value <= 1400) return 260;
  return 280;
});

const collectionNamesByImageId = computed(() => {
  const nameById = new Map(props.collections.map((collection) => [collection.id, collection.name]));
  return new Map(props.images.map((image) => [
    image.id,
    (image.collectionIds || []).flatMap((id) => {
      const name = nameById.get(id);
      return name ? [name] : [];
    }),
  ]));
});

function updateViewportWidth() {
  const next = window.innerWidth;
  if (Math.abs(next - viewportWidth.value) <= 10) return;
  viewportWidth.value = next;
}

function usesPhotoSwipe(image: ImageItem) {
  void image;
  return !props.managing;
}

function canOpenDirectly(image: ImageItem) {
  return usesPhotoSwipe(image) && (image.visibility === "public" || image.rawUrl.includes("share="));
}

function lightboxSource(image: ImageItem) {
  return canOpenDirectly(image) && image.largeUrl ? absoluteUrl(image.largeUrl) : undefined;
}

function lightboxDimensions(image: ImageItem) {
  const width = image.width || 1200;
  const height = image.height || 900;
  const canScaleToLarge = canOpenDirectly(image)
    && Boolean(image.largeUrl)
    && Boolean(image.width && image.height)
    && width > 1600
    && image.contentType !== "image/gif"
    && image.contentType !== "image/webp";
  if (!canScaleToLarge) return { width, height };
  return { width: 1600, height: Math.max(1, Math.round(height * (1600 / width))) };
}

function handleTileClick(event: MouseEvent, image: ImageItem) {
  if (props.managing) {
    event.preventDefault();
    event.stopPropagation();
    emit("toggleSelection", image.id);
    return;
  }
  if (!canOpenDirectly(image)) {
    event.preventDefault();
    event.stopPropagation();
    emit("selectImage", image.id);
    return;
  }
}

onMounted(() => window.addEventListener("resize", updateViewportWidth));
onUnmounted(() => window.removeEventListener("resize", updateViewportWidth));
</script>

<template>
  <div id="gallery-grid">
    <MasonryWall
      :items="images"
      :column-width="columnWidth"
      :gap="compact ? 12 : 18"
      :max-columns="columnCount"
      :ssr-columns="columnCount"
      :scroll-container="scrollContainer"
      :key-mapper="(image) => image.id"
      class="masonry"
      :class="{ compact }"
      @redraw="emit('layoutComplete')"
    >
      <template #default="{ item: image, index }">
        <div :key="image.id" class="tile-shell" :class="{ 'is-managed-selected': selectedIds?.includes(image.id) }">
          <a
            class="tile"
            :class="{ selected: image.id === selectedId, hidden: image.hidden }"
            :href="canOpenDirectly(image) ? absoluteUrl(image.rawUrl) : '#'"
            :data-pswp-src="lightboxSource(image)"
            :data-pswp-width="usesPhotoSwipe(image) ? lightboxDimensions(image).width : undefined"
            :data-pswp-height="usesPhotoSwipe(image) ? lightboxDimensions(image).height : undefined"
            :data-original-width="image.width || undefined"
            :data-original-height="image.height || undefined"
            :data-image-size="image.size || undefined"
            :data-image-tags="image.tags?.length ? image.tags.join(' · ') : undefined"
            :data-shareable="canOpenDirectly(image) ? 'true' : undefined"
            :data-page-url="absoluteUrl(image.pageUrl)"
            :data-raw-url="absoluteUrl(image.rawUrl)"
            :data-download-name="image.name"
            :data-image-name="image.name"
            :data-image-id="image.id"
            :target="canOpenDirectly(image) ? '_blank' : undefined"
            :tabindex="managing ? -1 : undefined"
            @click="handleTileClick($event, image)"
          >
            <div v-if="image.hidden" class="tile-hidden-mask" aria-hidden="true">
              <EyeOffIcon class="size-6" />
            </div>
            <ImageMedia
              :image="image"
              class-name="tile-media"
              :eager="index < columnCount * 2"
              :fetch-priority="index === 0 ? 'high' : undefined"
            />
          </a>

          <button
            v-if="managing"
            class="tile-select"
            :class="{ selected: selectedIds?.includes(image.id) }"
            type="button"
            :aria-pressed="selectedIds?.includes(image.id)"
            :aria-label="selectedIds?.includes(image.id) ? `取消选择 ${image.name}` : `选择 ${image.name}`"
            @click.stop="emit('toggleSelection', image.id)"
          >
            <CheckIcon class="size-4" />
          </button>

          <div
            v-if="managing && collectionNamesByImageId.get(image.id)?.length"
            class="tile-collections"
            role="group"
            :title="collectionNamesByImageId.get(image.id)?.join('、')"
            :aria-label="`${image.name} 已在合集：${collectionNamesByImageId.get(image.id)?.join('、')}`"
          >
            <span v-for="name in collectionNamesByImageId.get(image.id)" :key="`${image.id}-${name}`">
              {{ name }}
            </span>
          </div>

          <!-- Pinry 风格 hover 覆盖层 -->
          <div class="tile-overlay">
            <div class="tile-overlay-row">
              <span class="tile-name">{{ image.name }}</span>
              <button
                v-if="canDelete"
                class="tile-hide"
                type="button"
                :aria-label="image.hidden ? `取消隐藏 ${image.name}` : `隐藏 ${image.name}`"
                :title="image.hidden ? '取消隐藏' : '隐藏图片'"
                @click.stop="emit('toggleHidden', image.id, !image.hidden)"
              >
                <EyeOffIcon v-if="image.hidden" class="size-3.5" />
                <EyeIcon v-else class="size-3.5" />
              </button>
              <span
                v-if="showVisibility"
                class="tile-visibility"
                :title="image.visibility === 'public' ? '公开，所有人可见' : image.visibility === 'unlisted' ? '仅链接可见' : '私密，仅管理员可见'"
                :aria-label="image.visibility === 'public' ? '公开，所有人可见' : image.visibility === 'unlisted' ? '仅链接可见' : '私密，仅管理员可见'"
              >
                <Globe2Icon v-if="image.visibility === 'public'" class="size-3.5" />
                <LinkIcon v-else-if="image.visibility === 'unlisted'" class="size-3.5" />
                <LockIcon v-else class="size-3.5" />
              </span>
              <button
                v-if="canDelete"
                class="tile-delete"
                type="button"
                :aria-label="`删除 ${image.name}`"
                @click.stop="emit('deleteImage', image)"
              >
                <Trash2Icon class="size-3.5" />
              </button>
            </div>
            <div v-if="image.tags?.length" class="tile-tags" :aria-label="`${image.name} 的标签`">
              <button
                v-for="tag in image.tags"
                :key="`${image.id}-${tag}`"
                type="button"
                @click.stop="emit('selectTag', tag)"
              >
                {{ tag }}
              </button>
            </div>
          </div>
        </div>
      </template>
    </MasonryWall>
  </div>
</template>
