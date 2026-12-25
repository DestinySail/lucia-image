export function hasUnexpiredTokenShape(token: string, now = Date.now()): boolean {
  if (typeof token !== "string" || !token) return false;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot + 1 >= token.length) return false;
  const expiresAt = Number(token.slice(0, dot));
  return Number.isFinite(expiresAt) && expiresAt > now;
}
