<script setup lang="ts">
import { computed, onMounted, shallowRef } from "vue";
import {
  CopyIcon,
  FolderInputIcon,
  FolderMinusIcon,
  FolderPlusIcon,
  Link2OffIcon,
  Loader2Icon,
  PencilIcon,
  Trash2Icon,
  XIcon,
} from "@lucide/vue";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCopy } from "../composables/useCopy";
import { useToast } from "../composables/useToast";
import { useImagesStore } from "../stores/images";
import type { ImageMetadataPatch } from "../stores/images";
import type { ImageCollection, ImageVisibility } from "../types";
import { createCollectionAddPlan } from "../utils/collection-membership";
import { normalizeTags, parseTagInput, splitTagInput, validateTags } from "../utils/tag-validation";
import CollectionDialog from "./CollectionDialog.vue";
import ConfirmActionDialog from "./ConfirmActionDialog.vue";

const selectedIds = defineModel<string[]>("selectedIds", { required: true });
const managing = defineModel<boolean>("managing", { required: true });
const emit = defineEmits<{ collectionChanged: [] }>();
const store = useImagesStore();
const { copyText } = useCopy();
const { toast } = useToast();
const dialogOpen = shallowRef(false);
const exactTags = shallowRef("");
const exactCollectionIds = shallowRef<string[]>([]);
const exactVisibility = shallowRef<ImageVisibility>("private");
const addTags = shallowRef("");
const removeTags = shallowRef("");
const batchVisibility = shallowRef<"" | ImageVisibility>("");
const shareUrl = shallowRef("");
const shareUrlCopied = shallowRef(false);
const uncopiedShareWarning = shallowRef(false);
const dialogPending = shallowRef(false);
const dialogError = shallowRef("");
const collectionAddDialogOpen = shallowRef(false);
const collectionAddTargetId = shallowRef("");
const collectionAddPending = shallowRef(false);
const collectionAddError = shallowRef("");
const collectionRemovalPending = shallowRef(false);
const sharePending = shallowRef(false);
const collectionSwitching = shallowRef(false);
const collectionDialogOpen = shallowRef(false);
const collectionPending = shallowRef(false);
const collectionError = shallowRef("");
const editingCollection = shallowRef<ImageCollection | null>(null);
const confirmAction = shallowRef<"revoke" | "delete-selected" | "delete-collection" | null>(null);
const confirmPending = shallowRef(false);

const selectedImages = computed(() => selectedIds.value
  .map((id) => store.images.find((image) => image.id === id))
  .filter((image) => image !== undefined));
const singleImage = computed(() => selectedImages.value.length === 1 ? selectedImages.value[0] : null);
const activeCollection = computed(() => store.collections.find((item) => item.id === store.activeCollectionId));
const exactVisibilityControlled = computed(() => exactCollectionIds.value.length > 0);
const collectionAddOptions = computed(() => store.collections.map((collection) => ({
  collection,
  plan: createCollectionAddPlan(selectedImages.value, collection, store.collections),
})));
const selectedCollectionAddOption = computed(() => collectionAddOptions.value
  .find((option) => option.collection.id === collectionAddTargetId.value));
const confirmCopy = computed(() => {
  if (confirmAction.value === "revoke") return {
    title: "撤销分享链接？",
    description: "现有分享链接将立即失效。",
    label: "确认撤销",
  };
  if (confirmAction.value === "delete-selected") return {
    title: `删除选中的 ${selectedIds.value.length} 张图片？`,
    description: "图片和缩略图会被永久删除，此操作无法撤销。",
    label: "确认删除",
  };
  return {
    title: `删除合集“${activeCollection.value?.name || ""}”？`,
    description: "合集会被删除，图片文件会保留。",
    label: "删除合集",
  };
});

function reloadImagesKeepingSearch() {
  const activeSearch = store.listDescriptor?.search;
  return store.loadImages(activeSearch ? { search: activeSearch } : undefined);
}

onMounted(() => store.loadCollections());

async function setActiveCollection(event: Event) {
  collectionSwitching.value = true;
  try {
    selectedIds.value = [];
    await store.setActiveCollection((event.target as HTMLSelectElement).value);
    emit("collectionChanged");
  } finally {
    collectionSwitching.value = false;
  }
}

function startManaging() {
  managing.value = true;
  selectedIds.value = [];
}

function cancelManaging() {
  managing.value = false;
  selectedIds.value = [];
}

function openEditor() {
  dialogError.value = "";
  if (!selectedImages.value.length) return;
  shareUrl.value = "";
  shareUrlCopied.value = false;
  uncopiedShareWarning.value = false;
  if (singleImage.value) {
    exactTags.value = (singleImage.value.tags || []).join(", ");
    exactCollectionIds.value = [...(singleImage.value.collectionIds || [])];
    exactVisibility.value = singleImage.value.visibility || "private";
  } else {
    addTags.value = "";
    removeTags.value = "";
    batchVisibility.value = "";
  }
  dialogOpen.value = true;
}

function handleEditorOpenChange(nextOpen: boolean) {
  if (nextOpen) {
    dialogOpen.value = true;
    return;
  }
  if (dialogPending.value) return;
  if (shareUrl.value && !shareUrlCopied.value && !uncopiedShareWarning.value) {
    uncopiedShareWarning.value = true;
    return;
  }
  uncopiedShareWarning.value = false;
  dialogOpen.value = false;
}

function openCollectionAdder() {
  if (!selectedImages.value.length) return;
  collectionAddTargetId.value = "";
  collectionAddError.value = "";
  collectionAddDialogOpen.value = true;
}

function setCollectionAddDialogOpen(open: boolean) {
  if (!open && collectionAddPending.value) return;
  collectionAddDialogOpen.value = open;
}

async function addSelectedToCollection() {
  const option = selectedCollectionAddOption.value;
  if (!option || option.plan.conflictCount || !option.plan.updates.length || collectionAddPending.value) return;
  collectionAddPending.value = true;
  collectionAddError.value = "";
  try {
    const failed = await store.updateImagesSequential(option.plan.updates);
    selectedIds.value = failed;
    if (failed.length) {
      collectionAddError.value = store.message;
      toast(`${failed.length} 张加入失败`);
      return;
    }
    collectionAddDialogOpen.value = false;
    managing.value = false;
    toast(`已将 ${option.plan.updates.length} 张图片加入“${option.collection.name}”`);
  } finally {
    collectionAddPending.value = false;
  }
}

async function removeSelectedFromActiveCollection() {
  const collection = activeCollection.value;
  if (!collection || collectionRemovalPending.value) return;
  const updates = selectedImages.value
    .filter((image) => image.collectionIds?.includes(collection.id))
    .map((image) => ({
      id: image.id,
      patch: { collectionIds: (image.collectionIds || []).filter((id) => id !== collection.id) },
    }));
  if (!updates.length) {
    toast(`所选图片已不在“${collection.name}”中`);
    return;
  }

  collectionRemovalPending.value = true;
  try {
    const failed = await store.updateImagesSequential(updates);
    selectedIds.value = failed;
    if (!failed.length) managing.value = false;
    await reloadImagesKeepingSearch();
    emit("collectionChanged");
    toast(failed.length ? `${failed.length} 张移出失败` : `已从“${collection.name}”移出 ${updates.length} 张图片`);
  } finally {
    collectionRemovalPending.value = false;
  }
}

async function rotateShareLink() {
  if (!singleImage.value || sharePending.value) return;
  sharePending.value = true;
  dialogError.value = "";
  try {
    const url = await store.rotateShareLink(singleImage.value.id);
    if (!url) {
      dialogError.value = store.message;
      return;
    }
    shareUrl.value = url;
    shareUrlCopied.value = false;
    uncopiedShareWarning.value = false;
    exactVisibility.value = "unlisted";
    toast("新的分享链接已生成，旧链接已失效");
  } finally {
    sharePending.value = false;
  }
}

async function copyShareLink() {
  if (!shareUrl.value) return;
  if (await copyText(shareUrl.value, "已复制分享页链接")) {
    shareUrlCopied.value = true;
    uncopiedShareWarning.value = false;
  }
}

async function revokeShareLink() {
  if (!singleImage.value) return;
  confirmAction.value = "revoke";
}

function toggleExactCollection(id: string) {
  exactCollectionIds.value = exactCollectionIds.value.includes(id)
    ? exactCollectionIds.value.filter((item) => item !== id)
    : [...exactCollectionIds.value, id];
  const collection = store.collections.find((item) => item.id === exactCollectionIds.value[0]);
  if (collection) exactVisibility.value = collection.visibility;
}

async function saveEdits() {
  if (dialogPending.value) return;
  dialogPending.value = true;
  dialogError.value = "";
  try {
    if (singleImage.value) {
      // 与后端 normalizeTags() 同一套上限（20 项 / 每项 30 字），超限不再靠 400 才知道。
      const parsed = parseTagInput(exactTags.value);
      if (!parsed.ok) {
        dialogError.value = parsed.error;
        return;
      }
      const ok = await store.updateImageMetadata(singleImage.value.id, {
        tags: parsed.tags,
        collectionIds: exactCollectionIds.value,
        visibility: exactVisibility.value,
      });
      if (!ok) {
        dialogError.value = store.message;
        return;
      }
      if (shareUrl.value && !shareUrlCopied.value) {
        uncopiedShareWarning.value = true;
        toast("图片信息已更新，请先复制新生成的分享链接");
        return;
      }
      uncopiedShareWarning.value = false;
      dialogOpen.value = false;
      toast("图片信息已更新");
      return;
    }

    const additions = parseTagInput(addTags.value);
    if (!additions.ok) {
      dialogError.value = additions.error;
      return;
    }
    const removals = new Set(normalizeTags(splitTagInput(removeTags.value)).map((tag) => tag.toLocaleLowerCase()));
    const updates: Array<{ id: string; patch: ImageMetadataPatch }> = [];
    for (const image of selectedImages.value) {
      const kept = (image.tags || []).filter((tag) => !removals.has(tag.toLocaleLowerCase()));
      const validated = validateTags([...kept, ...additions.tags]);
      if (!validated.ok) {
        dialogError.value = `“${image.name}”：${validated.error}`;
        return;
      }
      updates.push({
        id: image.id,
        patch: {
          tags: validated.tags,
          ...(batchVisibility.value ? { visibility: batchVisibility.value } : {}),
        },
      });
    }
    const failed = await store.updateImagesSequential(updates);
    selectedIds.value = failed;
    if (!failed.length) {
      uncopiedShareWarning.value = false;
      dialogOpen.value = false;
      managing.value = false;
      await reloadImagesKeepingSearch();
    }
    toast(failed.length ? `${failed.length} 张更新失败` : "批量更新完成");
    if (failed.length) dialogError.value = store.message;
  } finally {
    dialogPending.value = false;
  }
}

function deleteSelected() {
  if (!selectedIds.value.length) return;
  confirmAction.value = "delete-selected";
}

async function confirmCurrentAction() {
  if (!confirmAction.value || confirmPending.value) return;
  confirmPending.value = true;
  try {
    if (confirmAction.value === "revoke" && singleImage.value) {
      if (!(await store.revokeShareLink(singleImage.value.id))) {
        toast(store.message);
        return;
      }
      shareUrl.value = "";
      shareUrlCopied.value = false;
      uncopiedShareWarning.value = false;
      exactVisibility.value = "private";
      toast("分享链接已撤销");
    } else if (confirmAction.value === "delete-selected") {
      const count = selectedIds.value.length;
      const failed: string[] = [];
      for (const id of selectedIds.value) {
        if (!(await store.deleteImage(id))) failed.push(id);
      }
      selectedIds.value = failed;
      if (!failed.length) managing.value = false;
      toast(failed.length ? `${failed.length} 张删除失败` : `已删除 ${count} 张图片`);
    } else if (confirmAction.value === "delete-collection" && activeCollection.value) {
      if (!(await store.deleteCollection(activeCollection.value.id))) {
        toast(store.message);
        return;
      }
      await reloadImagesKeepingSearch();
      toast("合集已删除");
    }
    confirmAction.value = null;
  } finally {
    confirmPending.value = false;
  }
}

function createCollection() {
  editingCollection.value = null;
  collectionError.value = "";
  collectionDialogOpen.value = true;
}

function editCollection() {
  if (!activeCollection.value) return;
  editingCollection.value = activeCollection.value;
  collectionError.value = "";
  collectionDialogOpen.value = true;
}

async function saveCollection(value: { name: string; visibility: "private" | "public" }) {
  if (collectionPending.value) return;
  collectionPending.value = true;
  collectionError.value = "";
  try {
    const ok = editingCollection.value
      ? await store.updateCollection(editingCollection.value.id, value.name, value.visibility)
      : await store.createCollection(value.name, value.visibility);
    if (!ok) {
      collectionError.value = store.message;
      return;
    }
    collectionDialogOpen.value = false;
    toast(editingCollection.value ? "合集已更新" : "合集已创建");
    if (editingCollection.value?.id === store.activeCollectionId) await reloadImagesKeepingSearch();
    if (editingCollection.value?.id === store.activeCollectionId) emit("collectionChanged");
  } finally {
    collectionPending.value = false;
  }
}

function deleteCollection() {
  if (activeCollection.value) confirmAction.value = "delete-collection";
}
</script>

<template>
  <section class="gallery-manager" aria-label="图库管理工具">
    <div class="gallery-manager-collections">
      <select
        class="gallery-manager-select"
        aria-label="按合集筛选"
        :value="store.activeCollectionId"
        :disabled="collectionSwitching || managing"
        @change="setActiveCollection"
      >
        <option value="">全部合集</option>
        <option v-for="collection in store.collections" :key="collection.id" :value="collection.id">
          {{ collection.name }} · {{ collection.visibility === "public" ? "公开" : "私密" }}
        </option>
      </select>
      <Loader2Icon v-if="collectionSwitching" class="size-4 animate-spin" aria-label="正在切换合集" />
      <Button variant="outline" size="icon-sm" type="button" aria-label="新建合集" :disabled="collectionSwitching || managing" @click="createCollection">
        <FolderPlusIcon />
      </Button>
      <Button
        variant="outline"
        size="icon-sm"
        type="button"
        aria-label="编辑当前合集"
        :disabled="!activeCollection || collectionSwitching || managing"
        @click="editCollection"
      >
        <PencilIcon />
      </Button>
      <Button
        variant="outline"
        size="icon-sm"
        type="button"
        aria-label="删除当前合集"
        :disabled="!activeCollection || collectionSwitching || managing"
        @click="deleteCollection"
      >
        <Trash2Icon />
      </Button>
    </div>

    <div class="gallery-manager-actions">
      <template v-if="managing">
        <span class="gallery-manager-count">已选 {{ selectedIds.length }} 张</span>
        <Button variant="outline" size="sm" type="button" :disabled="!selectedIds.length" @click="selectedIds = []">
          <XIcon data-icon="inline-start" /> 清空
        </Button>
        <Button variant="outline" size="sm" type="button" :disabled="!selectedIds.length" @click="openCollectionAdder">
          <FolderInputIcon data-icon="inline-start" /> 添加到合集
        </Button>
        <Button
          v-if="activeCollection"
          variant="outline"
          size="sm"
          type="button"
          :title="`从“${activeCollection.name}”移出`"
          :disabled="!selectedIds.length || collectionRemovalPending"
          @click="removeSelectedFromActiveCollection"
        >
          <Loader2Icon v-if="collectionRemovalPending" data-icon="inline-start" class="animate-spin" />
          <FolderMinusIcon v-else data-icon="inline-start" />
          {{ collectionRemovalPending ? "正在移出..." : "移出当前合集" }}
        </Button>
        <Button variant="outline" size="sm" type="button" :disabled="!selectedIds.length" @click="openEditor">
          编辑所选
        </Button>
        <Button variant="destructive" size="sm" type="button" :disabled="!selectedIds.length" @click="deleteSelected">
          删除
        </Button>
        <Button variant="secondary" size="sm" type="button" @click="cancelManaging">
          取消
        </Button>
      </template>
      <Button v-else variant="outline" size="sm" type="button" @click="startManaging">
        批量管理
      </Button>
    </div>
  </section>

  <Dialog :open="dialogOpen" @update:open="handleEditorOpenChange">
    <DialogContent class="gallery-edit-dialog" :show-close-button="!dialogPending">
      <DialogHeader>
        <DialogTitle>{{ singleImage ? "编辑图片" : `批量编辑 ${selectedImages.length} 张图片` }}</DialogTitle>
        <DialogDescription>标签使用逗号或换行分隔。</DialogDescription>
      </DialogHeader>

      <template v-if="singleImage">
        <label class="gallery-edit-field">
          <span>标签</span>
          <textarea v-model="exactTags" rows="3" maxlength="620" />
        </label>
        <div class="gallery-share-panel">
          <div class="gallery-share-actions">
            <Button
              variant="outline"
              size="sm"
              type="button"
              :disabled="sharePending || Boolean(singleImage.collectionIds?.length)"
              @click="rotateShareLink"
            >
              <Loader2Icon v-if="sharePending" data-icon="inline-start" class="animate-spin" />
              {{ sharePending ? "生成中..." : singleImage.visibility === "unlisted" ? "重新生成分享链接" : "生成分享链接" }}
            </Button>
            <Button v-if="shareUrl" variant="outline" size="sm" type="button" @click="copyShareLink">
              <CopyIcon data-icon="inline-start" /> 复制
            </Button>
            <Button
              v-if="singleImage.visibility === 'unlisted'"
              variant="destructive"
              size="sm"
              type="button"
              @click="revokeShareLink"
            >
              <Link2OffIcon data-icon="inline-start" /> 撤销
            </Button>
          </div>
          <input v-if="shareUrl" class="gallery-share-url" :value="shareUrl" readonly aria-label="新生成的分享链接">
          <small>链接明文只在生成后显示一次；重新生成会立即废止旧链接。</small>
          <p v-if="uncopiedShareWarning" class="gallery-dialog-error" role="alert">新生成的分享链接尚未复制，关闭后将无法再次查看。请先复制，或再次关闭以放弃。</p>
        </div>
        <label class="gallery-edit-field">
          <span>可见性</span>
          <select v-model="exactVisibility" class="gallery-manager-select" :disabled="exactVisibilityControlled">
            <option value="private">私密</option>
            <option value="public">公开</option>
            <option v-if="singleImage.visibility === 'unlisted'" value="unlisted">仅链接可见</option>
          </select>
          <small v-if="exactVisibilityControlled">可见性由所属合集控制</small>
        </label>
        <fieldset class="gallery-edit-collections">
          <legend>所属合集</legend>
          <label v-for="collection in store.collections" :key="collection.id">
            <input
              type="checkbox"
              :checked="exactCollectionIds.includes(collection.id)"
              @change="toggleExactCollection(collection.id)"
            >
            {{ collection.name }}
          </label>
          <span v-if="!store.collections.length">暂无合集</span>
        </fieldset>
      </template>

      <template v-else>
        <label class="gallery-edit-field">
          <span>添加标签</span>
          <textarea v-model="addTags" rows="2" />
        </label>
        <label class="gallery-edit-field">
          <span>移除标签</span>
          <textarea v-model="removeTags" rows="2" />
        </label>
        <label class="gallery-edit-field">
          <span>批量可见性</span>
          <select v-model="batchVisibility" class="gallery-manager-select">
            <option value="">不修改</option>
            <option value="private">私密</option>
            <option value="public">公开</option>
          </select>
        </label>
      </template>

      <p v-if="dialogError" class="gallery-dialog-error" role="alert">{{ dialogError }}</p>

      <DialogFooter>
        <Button variant="outline" type="button" :disabled="dialogPending" @click="handleEditorOpenChange(false)">取消</Button>
        <Button type="button" :disabled="dialogPending" @click="saveEdits">
          <Loader2Icon v-if="dialogPending" data-icon="inline-start" class="animate-spin" />
          {{ dialogPending ? "保存中..." : "保存更改" }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>

  <Dialog :open="collectionAddDialogOpen" @update:open="setCollectionAddDialogOpen">
    <DialogContent class="gallery-edit-dialog" :show-close-button="!collectionAddPending" :aria-busy="collectionAddPending">
      <DialogHeader>
        <DialogTitle>添加 {{ selectedImages.length }} 张图片到合集</DialogTitle>
        <DialogDescription>已加入的图片不会重复更新；完成后保留当前列表。</DialogDescription>
      </DialogHeader>

      <fieldset v-if="store.collections.length" class="gallery-add-collections" :disabled="collectionAddPending">
        <legend class="sr-only">选择目标合集</legend>
        <label
          v-for="option in collectionAddOptions"
          :key="option.collection.id"
          class="gallery-add-collection"
          :class="{
            selected: collectionAddTargetId === option.collection.id,
            disabled: option.plan.conflictCount || !option.plan.updates.length,
          }"
        >
          <input
            v-model="collectionAddTargetId"
            type="radio"
            name="collection-add-target"
            :value="option.collection.id"
            :disabled="Boolean(option.plan.conflictCount) || !option.plan.updates.length"
          >
          <span class="gallery-add-collection-copy">
            <span class="gallery-add-collection-heading">
              <strong>{{ option.collection.name }}</strong>
              <span class="gallery-add-collection-visibility">
                {{ option.collection.visibility === "public" ? "公开" : "私密" }}
              </span>
              <span>已加入 {{ option.plan.alreadyCount }}/{{ selectedImages.length }} 张</span>
            </span>
            <small v-if="option.plan.conflictCount" class="gallery-add-collection-conflict">
              不可加入：{{ option.plan.conflictCount }} 张图片已属于不同可见性的合集。
            </small>
            <small v-else-if="!option.plan.updates.length">已全部加入，无需重复更新。</small>
            <small v-else>将新增 {{ option.plan.updates.length }} 张，原有合集归属会保留。</small>
          </span>
        </label>
      </fieldset>
      <p v-else class="gallery-add-empty">暂无合集，请先关闭弹窗并新建合集。</p>

      <p v-if="collectionAddPending" class="gallery-add-empty" role="status" aria-live="polite">{{ store.message }}</p>
      <p v-if="collectionAddError" class="gallery-dialog-error" role="alert">{{ collectionAddError }}</p>

      <DialogFooter>
        <Button variant="outline" type="button" :disabled="collectionAddPending" @click="collectionAddDialogOpen = false">
          取消
        </Button>
        <Button
          type="button"
          :disabled="collectionAddPending || !selectedCollectionAddOption?.plan.updates.length"
          @click="addSelectedToCollection"
        >
          <Loader2Icon v-if="collectionAddPending" data-icon="inline-start" class="animate-spin" />
          {{ collectionAddPending
            ? "添加中..."
            : selectedCollectionAddOption
              ? `添加 ${selectedCollectionAddOption.plan.updates.length} 张`
              : "选择合集" }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>

  <CollectionDialog
    v-model:open="collectionDialogOpen"
    :collection="editingCollection"
    :pending="collectionPending"
    :error="collectionError"
    @submit="saveCollection"
  />

  <ConfirmActionDialog
    :open="confirmAction !== null"
    :title="confirmCopy.title"
    :description="confirmCopy.description"
    :confirm-label="confirmCopy.label"
    :pending="confirmPending"
    @update:open="confirmAction = $event ? confirmAction : null"
    @confirm="confirmCurrentAction"
  />
</template>
