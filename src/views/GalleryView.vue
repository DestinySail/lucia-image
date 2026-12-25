<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, shallowRef, useTemplateRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  ArrowUpIcon,
  ImagePlusIcon,
  LinkIcon,
  Loader2Icon,
  RefreshCwIcon,
  SearchIcon,
  XIcon,
} from "@lucide/vue";
import { usePhotoSwipeGallery } from "../composables/usePhotoSwipe";
import { useCopy } from "../composables/useCopy";
import { useToast } from "../composables/useToast";
import WelcomeView from "../components/WelcomeView.vue";
import GalleryGrid from "../components/GalleryGrid.vue";
import BrandTitle from "../components/BrandTitle.vue";
import ImageDetail from "../components/ImageDetail.vue";
import { useImagesStore } from "../stores/images";
import type { ImageItem } from "../types";
import { canAttemptAppend } from "../utils/gallery-append-retry";
import { createGalleryLoadGate, reconcileAuthenticatedThumbnails, releaseAuthenticatedThumbnails } from "../utils/gallery-loading";

// 管理端 UI（批量管理 + 确认对话框）都依赖 reka-ui 的 Dialog，是匿名首屏最大的一块
// 非必要依赖；只有登录后才会渲染，所以改成异步加载，匿名访客不再为它付流量。
const GalleryManager = defineAsyncComponent(() => import("../components/GalleryManager.vue"));
const ConfirmActionDialog = defineAsyncComponent(() => import("../components/ConfirmActionDialog.vue"));

const store = useImagesStore();
const route = useRoute();
const router = useRouter();
const shouldRouteBackOnClose = shallowRef(false);
const searchInput = shallowRef("");
const searchQuery = shallowRef("");
const activeTag = shallowRef("");
const searching = shallowRef(false);
const hasSearched = shallowRef(false);
const loadMoreTrigger = useTemplateRef<HTMLElement>("loadMoreTrigger");
const galleryBody = useTemplateRef<HTMLElement>("galleryBody");
const showBackTop = shallowRef(false);
const loadingMore = shallowRef(false);
const scrollingDown = shallowRef(false);
const showLanding = shallowRef(route.name === "gallery" && !store.isAuthenticated);
const managing = shallowRef(false);
const selectedIds = shallowRef<string[]>([]);
const sharedImage = shallowRef<ImageItem | null>(null);
const shareLoading = shallowRef(false);
const shareError = shallowRef("");
const deleteTarget = shallowRef<ImageItem | null>(null);
const deletePending = shallowRef(false);
const deleteError = shallowRef("");
let loadMoreObserver: IntersectionObserver | null = null;
let lastScrollTop = 0;
const loadMoreGate = createGalleryLoadGate();
let protectedPreviewUrl = "";
let protectedPreviewController: AbortController | null = null;
const { copyText } = useCopy();
const { toast } = useToast();
const gallery = usePhotoSwipeGallery("#gallery-grid", () => {
  releaseProtectedPreview();
  if (shouldRouteBackOnClose.value && router.currentRoute.value.name === "image") {
    shouldRouteBackOnClose.value = false;
    void router.push({ name: "gallery" });
  }
}, handleGalleryChange);

const selectedIdFromRoute = computed(() => {
  const id = route.params.id;
  return typeof id === "string" ? id : undefined;
});
const shareTokenFromRoute = computed(() => typeof route.query.share === "string" ? route.query.share : "");
const isTokenizedShare = computed(() => route.name === "image" && Boolean(shareTokenFromRoute.value));
const galleryImages = computed(() => store.visibleImages);
const hasMoreImages = computed(() => store.hasMoreImages);
const showEmpty = computed(() => hasSearched.value && searchQuery.value && !galleryImages.value.length && !searching.value);
const showAllLoaded = computed(
  () => !store.loading && !searching.value && !hasMoreImages.value && galleryImages.value.length > 0 &&
    !store.appendPaused && !store.listStale,
);

// ponytail: 从当前已加载图片聚合热门标签；上限 12 个，避免 chips 过长
const popularTags = computed(() => {
  const counts = new Map<string, number>();
  for (const image of store.images) {
    for (const tag of image.tags || []) {
      const t = tag.trim();
      if (!t) continue;
      counts.set(t, (counts.get(t) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh"))
    .slice(0, 12)
    .map(([tag]) => tag);
});

onMounted(async () => {
  if (isTokenizedShare.value) await loadSharedImage();
  else await loadGallery();
});

onUnmounted(() => {
  loadMoreObserver?.disconnect();
  releaseProtectedPreview();
});

watch(
  () => store.isAuthenticated,
  async (isAuthenticated) => {
    if (isTokenizedShare.value) return;
    if (isAuthenticated) showLanding.value = false;
    await store.loadImages({ preferredId: selectedIdFromRoute.value });
    await initGalleryForSelected();
  },
  { flush: "post" },
);

watch(
  [hasMoreImages, loadMoreTrigger, galleryBody],
  ([hasMore, trigger, body]) => {
    if (hasMore && trigger && body) void setupLoadMoreObserver();
    else {
      loadMoreObserver?.disconnect();
      loadMoreGate.updateIntersection(false);
    }
  },
  { flush: "post" },
);

async function loadGallery() {
  await store.loadImages({ preferredId: selectedIdFromRoute.value, reuse: true });
  await initGalleryForSelected();
}

async function initGalleryForSelected() {
  const id = selectedIdFromRoute.value;
  if (id && !store.images.some((image) => image.id === id)) {
    await loadSingleImage(id);
  }
  if (showLanding.value) return;
  await nextTick();
  gallery.init();
  if (id) openSelectedImage(id, true);
}

async function loadSingleImage(id: string) {
  try {
    const share = shareTokenFromRoute.value ? `?share=${encodeURIComponent(shareTokenFromRoute.value)}` : "";
    const response = await fetch(`/api/images/${id}${share}`, {
      headers: !share && store.adminToken ? { "x-admin-token": store.adminToken } : {},
    });
    if (!response.ok) {
      releaseAuthenticatedThumbnails(store.images.filter((image) => image.id === id));
      store.images = store.images.filter((image) => image.id !== id);
      return false;
    }
    const data = await response.json();
    if (data.image) {
      const previousImages = store.images;
      store.images = [data.image, ...previousImages.filter((image) => image.id !== id)];
      reconcileAuthenticatedThumbnails(previousImages, store.images);
      return true;
    }
  } catch {
    // 单图加载失败不影响整体
  }
  return false;
}

async function loadSharedImage() {
  const id = selectedIdFromRoute.value;
  if (!id || !shareTokenFromRoute.value) return;
  shareLoading.value = true;
  shareError.value = "";
  sharedImage.value = null;
  try {
    const response = await fetch(`/api/images/${encodeURIComponent(id)}?share=${encodeURIComponent(shareTokenFromRoute.value)}`);
    const data = response.ok ? await response.json() : null;
    if (!data?.image) throw new Error("Not found");
    sharedImage.value = data.image;
  } catch {
    shareError.value = "分享链接无效或已撤销。";
  } finally {
    shareLoading.value = false;
  }
}

watch([selectedIdFromRoute, shareTokenFromRoute], async ([id]) => {
  if (!id) return;
  if (isTokenizedShare.value) {
    await loadSharedImage();
    return;
  }
  showLanding.value = false;
  const loaded = await loadSingleImage(id);
  if (!loaded) return;
  await nextTick();
  gallery.init();
  openSelectedImage(id, true);
});

async function doSearch(tagOverride?: string) {
  const trimmed = (tagOverride ?? searchInput.value).trim();
  searchInput.value = trimmed;
  searchQuery.value = trimmed;
  hasSearched.value = true;
  searching.value = true;
  if (tagOverride !== undefined) {
    activeTag.value = tagOverride;
  } else if (trimmed && popularTags.value.includes(trimmed)) {
    activeTag.value = trimmed;
  } else if (!trimmed) {
    activeTag.value = "";
  } else {
    activeTag.value = "";
  }
  try {
    if (trimmed) {
      await store.loadImages({ search: trimmed });
    } else {
      await store.loadImages();
    }
    await nextTick();
    gallery.init();
  } finally {
    searching.value = false;
  }
}

async function clearSearch() {
  searchInput.value = "";
  searchQuery.value = "";
  activeTag.value = "";
  hasSearched.value = false;
  await store.loadImages();
  await nextTick();
  gallery.init();
}

function selectPopularTag(tag: string) {
  if (!tag) {
    void clearSearch();
    return;
  }
  void doSearch(tag);
}

function openSelectedImage(id: string, routeBack = false) {
  store.select(id);
  shouldRouteBackOnClose.value = routeBack;
  gallery.openById(id);
}

async function setupLoadMoreObserver() {
  loadMoreObserver?.disconnect();
  loadMoreGate.updateIntersection(false);
  await nextTick();
  if (!hasMoreImages.value || !loadMoreTrigger.value || !galleryBody.value) return;

  loadMoreObserver = new IntersectionObserver(
    (entries) => {
      loadMoreGate.updateIntersection(entries.some((entry) => entry.isIntersecting));
      maybeLoadMore();
    },
    { root: galleryBody.value, rootMargin: "640px 0px" },
  );
  loadMoreObserver.observe(loadMoreTrigger.value);
}

function maybeLoadMore() {
  // FE-9：append 失败退避中就不再触发下一页，避免重复打同一个失败请求。
  if (!canAttemptAppend(store.appendRetry, Date.now())) return;
  if (loadMoreGate.shouldLoad({
    hasMore: hasMoreImages.value,
    loading: store.loading || loadingMore.value,
    scrollingDown: scrollingDown.value,
  })) void loadMoreImages();
}

async function loadMoreImages() {
  if (!canAttemptAppend(store.appendRetry, Date.now())) return;
  if (!loadMoreGate.shouldLoad({
    hasMore: hasMoreImages.value,
    loading: store.loading || loadingMore.value,
    scrollingDown: scrollingDown.value,
  })) return;

  loadMoreObserver?.disconnect();
  scrollingDown.value = false;
  loadingMore.value = true;
  const query = searchQuery.value.trim();
  const previousCount = galleryImages.value.length;
  await store.loadImages({ append: true, ...(query ? { search: query } : {}) });
  await nextTick();
  gallery.init();
  if (galleryImages.value.length === previousCount) onGalleryLayoutComplete();
}

function onGalleryLayoutComplete() {
  loadingMore.value = false;
  scrollingDown.value = false;
  lastScrollTop = galleryBody.value?.scrollTop || 0;
  void setupLoadMoreObserver();
}

function selectImage(id: string) {
  openSelectedImage(id);
}

function handleGalleryChange(id: string, protectedImage: boolean) {
  store.select(id);
  releaseProtectedPreview();
  if (!protectedImage) return;
  const image = store.images.find((item) => item.id === id);
  if (image && store.adminToken) void loadProtectedPreview(image);
}

async function loadProtectedPreview(image: ImageItem) {
  const controller = new AbortController();
  protectedPreviewController = controller;
  let objectUrl = "";
  try {
    const response = await fetch(image.rawUrl, {
      headers: { "x-admin-token": store.adminToken },
      signal: controller.signal,
    });
    if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) {
      throw new Error("Protected image request failed");
    }
    const blob = await response.blob();
    if (controller.signal.aborted) return;
    objectUrl = URL.createObjectURL(blob);
    const preview = new Image();
    preview.src = objectUrl;
    await preview.decode();
    if (controller.signal.aborted || protectedPreviewController !== controller) return;
    if (!gallery.replaceCurrentSource(image.id, objectUrl)) return;
    protectedPreviewUrl = objectUrl;
    objectUrl = "";
  } catch {
    if (!controller.signal.aborted && protectedPreviewController === controller) {
      toast("原图加载失败，请重试");
    }
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    if (protectedPreviewController === controller) {
      protectedPreviewController = null;
    }
  }
}

function releaseProtectedPreview() {
  protectedPreviewController?.abort();
  protectedPreviewController = null;
  if (protectedPreviewUrl) URL.revokeObjectURL(protectedPreviewUrl);
  protectedPreviewUrl = "";
}

async function toggleHidden(id: string, hidden: boolean) {
  if (!(await store.updateImageMetadata(id, { hidden }))) return;
  toast(hidden ? "图片已隐藏" : "图片已取消隐藏");
}

function toggleSelection(id: string) {
  selectedIds.value = selectedIds.value.includes(id)
    ? selectedIds.value.filter((item) => item !== id)
    : [...selectedIds.value, id];
}

function selectTag(tag: string) {
  void doSearch(tag);
}

function deleteImage(image: ImageItem) {
  deleteError.value = "";
  deleteTarget.value = image;
}

async function confirmDeleteImage() {
  if (!deleteTarget.value || deletePending.value) return;
  deletePending.value = true;
  try {
    if (await store.deleteImage(deleteTarget.value.id)) deleteTarget.value = null;
    else deleteError.value = store.message;
  } finally {
    deletePending.value = false;
  }
}

function copySiteLink() {
  void copyText(location.origin, "已复制站点链接");
}

async function refreshImages() {
  const query = searchQuery.value.trim();
  await store.loadImages(query ? { search: query } : undefined);
  await nextTick();
  gallery.init();
  toast("列表已刷新");
}

async function goUpload() {
  if (!store.isAuthenticated) await store.restoreSession();
  await router.push({ name: "admin" });
}

async function collectionChanged() {
  if (!store.listDescriptor?.search) {
    searchInput.value = "";
    searchQuery.value = "";
    activeTag.value = "";
    hasSearched.value = false;
  }
  await nextTick();
  gallery.init();
}

function onScroll() {
  const scrollTop = galleryBody.value?.scrollTop || 0;
  if (scrollTop !== lastScrollTop) scrollingDown.value = scrollTop > lastScrollTop;
  lastScrollTop = scrollTop;
  showBackTop.value = scrollTop > 600;
  maybeLoadMore();
}

function scrollToTop() {
  scrollingDown.value = false;
  const reduced = typeof window !== "undefined"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  galleryBody.value?.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
}

async function enterPublicGallery() {
  showLanding.value = false;
  await nextTick();
  gallery.init();
}
</script>

<template>
  <main v-if="isTokenizedShare" class="workspace starfield-workspace shared-image-page">
    <div class="starfield-bg" aria-hidden="true" />
    <div v-if="shareLoading" class="search-loading-card">
      <Loader2Icon class="search-loading-icon animate-spin" aria-hidden="true" />
      <span>正在加载分享图片...</span>
    </div>
    <p v-else-if="shareError" class="empty-state">{{ shareError }}</p>
    <ImageDetail v-else-if="sharedImage" :image="sharedImage" @close="router.push({ name: 'gallery' })" />
  </main>

  <WelcomeView v-else-if="showLanding" @enter-gallery="enterPublicGallery" />

  <main v-else class="workspace starfield-workspace gallery-workspace">
    <div class="starfield-bg" aria-hidden="true" />

    <Teleport to="body">
      <div v-if="searching" class="search-loading-overlay">
        <div class="search-loading-card">
          <Loader2Icon class="search-loading-icon animate-spin" aria-hidden="true" />
          <span>搜索中...</span>
        </div>
      </div>
    </Teleport>

    <section class="gallery-pane" aria-labelledby="gallery-title">
      <header class="galaxy-header">
        <div class="galaxy-header-row">
          <BrandTitle id="gallery-title" as="h1" size="sm" class="galaxy-brand-title" />

          <form class="galaxy-search" @submit.prevent="doSearch()">
            <input
              v-model="searchInput"
              type="search"
              class="galaxy-search-input"
              placeholder="搜索图片、标签或描述..."
              aria-label="搜索图片、标签或描述"
            />
            <button v-if="searchInput" type="button" class="galaxy-search-clear" aria-label="清空搜索" @click="clearSearch">
              <XIcon class="size-4" aria-hidden="true" />
            </button>
            <button type="submit" class="galaxy-search-submit" aria-label="搜索" :disabled="searching">
              <SearchIcon class="size-4" aria-hidden="true" />
            </button>
          </form>

          <div class="galaxy-actions">
            <button
              type="button"
              class="galaxy-icon-btn"
              :disabled="store.loading"
              aria-label="刷新列表"
              title="刷新列表"
              @click="refreshImages"
            >
              <RefreshCwIcon class="size-4" :class="{ 'animate-spin': store.loading }" />
            </button>
            <button type="button" class="galaxy-icon-btn" aria-label="复制站点链接" title="复制站点链接" @click="copySiteLink">
              <LinkIcon class="size-4" />
            </button>
            <button type="button" class="galaxy-upload-btn" @click="goUpload">
              <ImagePlusIcon class="size-4" aria-hidden="true" />
              上传
            </button>
          </div>
        </div>

        <div class="galaxy-tags" role="toolbar" aria-label="热门标签">
          <button
            type="button"
            class="galaxy-tag"
            :class="{ active: !activeTag }"
            :aria-pressed="!activeTag"
            @click="selectPopularTag('')"
          >
            全部
          </button>
          <button
            v-for="tag in popularTags"
            :key="tag"
            type="button"
            class="galaxy-tag"
            :class="{ active: activeTag === tag }"
            :aria-pressed="activeTag === tag"
            @click="selectPopularTag(tag)"
          >
            {{ tag }}
          </button>
        </div>

        <p class="galaxy-status">{{ store.message }}</p>

        <GalleryManager
          v-if="store.isAuthenticated"
          v-model:managing="managing"
          v-model:selected-ids="selectedIds"
          @collection-changed="collectionChanged"
        />
      </header>

      <div ref="galleryBody" class="gallery-body" @scroll.passive="onScroll">
        <GalleryGrid
          :images="galleryImages"
          :collections="store.collections"
          :compact="false"
          :can-delete="store.isAuthenticated"
          :show-visibility="store.isAuthenticated"
          :managing="managing"
          :selected-ids="selectedIds"
          :scroll-container="galleryBody"
          @select-image="selectImage"
          @select-tag="selectTag"
          @delete-image="deleteImage"
          @toggle-hidden="toggleHidden"
          @toggle-selection="toggleSelection"
          @layout-complete="onGalleryLayoutComplete"
        />
        <p v-if="showEmpty" class="empty-state">没有相关标签的图片</p>
        <div v-if="hasMoreImages" ref="loadMoreTrigger" class="load-more-sentinel" aria-hidden="true">
          <span></span>
        </div>
        <p v-else-if="showAllLoaded" class="load-end-hint">已全部加载</p>
      </div>
    </section>

    <Teleport to="body">
      <Transition name="back-top">
        <button
          v-if="showBackTop"
          class="back-top-btn"
          type="button"
          aria-label="回到顶部"
          @click="scrollToTop"
        >
          <ArrowUpIcon class="size-5" />
        </button>
      </Transition>
    </Teleport>
  </main>

  <ConfirmActionDialog
    v-if="store.isAuthenticated || deleteTarget !== null"
    :open="deleteTarget !== null"
    title="删除这张图片？"
    :description="`“${deleteTarget?.name || ''}”及其缩略图会被永久删除。`"
    :pending="deletePending"
    :error="deleteError"
    @update:open="deleteTarget = $event ? deleteTarget : null"
    @confirm="confirmDeleteImage"
  />
</template>
