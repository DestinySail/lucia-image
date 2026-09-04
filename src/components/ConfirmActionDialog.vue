<script setup lang="ts">
import { Loader2Icon } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const props = withDefaults(defineProps<{
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  pending?: boolean;
  error?: string;
}>(), {
  confirmLabel: "确认删除",
  pending: false,
  error: "",
});

const emit = defineEmits<{
  "update:open": [open: boolean];
  confirm: [];
}>();

function updateOpen(open: boolean) {
  if (!props.pending) emit("update:open", open);
}
</script>

<template>
  <Dialog :open="open" @update:open="updateOpen">
    <DialogContent :show-close-button="!pending">
      <DialogHeader>
        <DialogTitle>{{ title }}</DialogTitle>
        <DialogDescription>{{ description }}</DialogDescription>
      </DialogHeader>
      <p v-if="error" class="gallery-dialog-error" role="alert">{{ error }}</p>
      <DialogFooter>
        <Button variant="outline" type="button" :disabled="pending" @click="emit('update:open', false)">取消</Button>
        <Button variant="destructive" type="button" :disabled="pending" @click="emit('confirm')">
          <Loader2Icon v-if="pending" data-icon="inline-start" class="animate-spin" />
          {{ pending ? "处理中..." : confirmLabel }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
