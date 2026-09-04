<script setup lang="ts">
import { computed, shallowRef, watch } from "vue";
import { Loader2Icon } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ImageCollection } from "../types";

const props = withDefaults(defineProps<{
  open: boolean;
  collection?: ImageCollection | null;
  pending?: boolean;
  error?: string;
}>(), {
  collection: null,
  pending: false,
  error: "",
});

const emit = defineEmits<{
  "update:open": [open: boolean];
  submit: [value: { name: string; visibility: "private" | "public" }];
}>();

const name = shallowRef("");
const visibility = shallowRef<"private" | "public">("private");
const editing = computed(() => Boolean(props.collection));
const canSubmit = computed(() => name.value.trim().length > 0 && !props.pending);

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    name.value = props.collection?.name || "";
    visibility.value = props.collection?.visibility || "private";
  },
);

function updateOpen(open: boolean) {
  if (!props.pending) emit("update:open", open);
}

function submit() {
  const normalizedName = name.value.trim();
  if (!normalizedName || props.pending) return;
  emit("submit", { name: normalizedName, visibility: visibility.value });
}
</script>

<template>
  <Dialog :open="open" @update:open="updateOpen">
    <DialogContent :show-close-button="!pending">
      <DialogHeader>
        <DialogTitle>{{ editing ? "编辑合集" : "新建合集" }}</DialogTitle>
        <DialogDescription>合集可见性会应用到所有成员图片。</DialogDescription>
      </DialogHeader>
      <form class="gallery-collection-form" @submit.prevent="submit">
        <label class="gallery-edit-field">
          <span>合集名称</span>
          <Input v-model="name" maxlength="60" autofocus :disabled="pending" />
        </label>
        <label class="gallery-edit-field">
          <span>可见性</span>
          <select v-model="visibility" class="gallery-manager-select" :disabled="pending">
            <option value="private">私密</option>
            <option value="public">公开</option>
          </select>
        </label>
        <p v-if="error" class="gallery-dialog-error" role="alert">{{ error }}</p>
        <DialogFooter>
          <Button variant="outline" type="button" :disabled="pending" @click="emit('update:open', false)">取消</Button>
          <Button type="submit" :disabled="!canSubmit">
            <Loader2Icon v-if="pending" data-icon="inline-start" class="animate-spin" />
            {{ pending ? "保存中..." : "保存" }}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>
