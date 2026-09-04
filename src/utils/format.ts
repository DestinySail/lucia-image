export function formatSize(size: number) {
  return size > 1024 * 1024
    ? `${(size / 1024 / 1024).toFixed(1)} MB`
    : `${Math.ceil(size / 1024)} KB`;
}

export function formatDate(value?: string) {
  if (!value) return "示例图片";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

export function absoluteUrl(path: string) {
  if (!path || path === "#") return window.location.href;
  return new URL(path, window.location.origin).href;
}
