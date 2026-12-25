export function formatSize(size: number) {
  return size > 1024 * 1024
    ? `${(size / 1024 / 1024).toFixed(1)} MB`
    : `${Math.ceil(size / 1024)} KB`;
}

export function absoluteUrl(path: string) {
  if (!path || path === "#") return window.location.href;
  return new URL(path, window.location.origin).href;
}
