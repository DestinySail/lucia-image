import { shallowRef } from "vue";

export interface ToastItem {
  id: number;
  message: string;
}

const toasts = shallowRef<ToastItem[]>([]);
let nextId = 0;

export function useToast() {
  function toast(message: string, duration = 2400) {
    const id = nextId++;
    toasts.value = [{ id, message }, ...toasts.value];
    setTimeout(() => {
      toasts.value = toasts.value.filter((t) => t.id !== id);
    }, duration);
  }

  return { toasts, toast };
}
