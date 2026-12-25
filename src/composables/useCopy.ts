import { useClipboard } from "@vueuse/core";
import { useToast } from "./useToast";

export function useCopy() {
  const { copy } = useClipboard({ legacy: true });
  const { toast } = useToast();

  async function copyText(text: string, successMessage = "已复制到剪贴板") {
    if (!text) return false;
    try {
      await copy(text);
      toast(successMessage);
      return true;
    } catch {
      toast("复制失败，请手动复制");
      return false;
    }
  }

  return { copyText };
}
