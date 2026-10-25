/**
 * B-8 新契约：`POST /api/auth` 限流命中返回 `429` + `Retry-After: 60`，密码错仍是 `401`。
 * 之前 `login()` 只分成功/失败，429 会被说成"密码不正确"，用户会一直重试、一直撞限流。
 */

export const LOGIN_RATE_LIMIT_FALLBACK_SECONDS = 60;
export const LOGIN_WRONG_PASSWORD_MESSAGE = "密码不正确。";
export const LOGIN_FAILURE_MESSAGE = "登录失败，请稍后重试。";

/**
 * 解析 `Retry-After`：支持秒数（后端契约就是 "60"）与 HTTP-date 两种合法写法。
 * 缺失 / 无法解析时回落到 60 秒。
 */
export function parseRetryAfterSeconds(value: string | null | undefined, now = Date.now()): number {
  const raw = (value ?? "").trim();
  if (/^\d+$/.test(raw)) return Math.max(1, Number(raw));
  const timestamp = Date.parse(raw);
  if (Number.isFinite(timestamp)) return Math.max(1, Math.ceil((timestamp - now) / 1000));
  return LOGIN_RATE_LIMIT_FALLBACK_SECONDS;
}

/** 登录失败的中文提示：429 说明"过一会儿再来"，401/403 是密码不对，5xx 才说"稍后重试"。 */
export function loginFailureMessage(status: number, retryAfter?: string | null): string {
  if (status === 429) {
    return `登录尝试过于频繁，请 ${parseRetryAfterSeconds(retryAfter)} 秒后再试。`;
  }
  // 2xx 却没下发 token（异常响应）：沿用既有文案，避免把"密码不对"改成误导性提示。
  if (status >= 200 && status < 300) return LOGIN_WRONG_PASSWORD_MESSAGE;
  if (status === 401 || status === 403) return LOGIN_WRONG_PASSWORD_MESSAGE;
  return LOGIN_FAILURE_MESSAGE;
}
