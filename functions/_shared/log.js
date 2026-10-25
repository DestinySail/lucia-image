// D1: 结构化日志。每次调用输出**一行 JSON**，`wrangler tail` / Logpush 可以直接按 events 过滤：
//   wrangler tail | grep '"event":"index_write_fail"'
//
// 三条硬约束（都用测试钉住了，见 log.test.js）：
// 1) 永不抛错 —— 日志失败绝不能把一次正常请求变成 500。
// 2) 字段值安全序列化 —— 循环引用 / Error / 超长字符串（模型输出）都不能把日志变成噪音或异常。
// 3) 敏感字段按名字脱敏 —— 密码、admin token、share token 永远不进日志（见 REDACTED_KEYS）。

const MAX_STRING = 300;
const MAX_ARRAY_ITEMS = 20;
const MAX_OBJECT_KEYS = 40;
const MAX_DEPTH = 3;

// 逐字段名脱敏（大小写不敏感）。这是最后一道防线：调用方本来就不该把这些值传进来。
const REDACTED_KEYS = new Set([
  "password",
  "adminpassword",
  "x-admin-password",
  "token",
  "admintoken",
  "x-admin-token",
  "authorization",
  "cookie",
  "set-cookie",
  "sharetoken",
  "sharetokenhash",
  "share",
  "secret",
  "signature",
  "apikey",
]);

const WRITERS = { info: "log", warn: "warn", error: "error" };

/**
 * Write one structured log line.
 *
 * @param {"info"|"warn"|"error"} level
 * @param {string} event 机器可读的事件名（snake_case，见报告里的事件名清单）
 * @param {Record<string, unknown>} [fields] 附加上下文字段
 * @param {{ANALYTICS?: {writeDataPoint: Function}}} [env] 可选：存在 Analytics Engine binding 时额外写事件
 */
export function log(level, event, fields = {}, env = null) {
  const normalized = WRITERS[level] ? level : "info";
  const name = String(event || "unknown");
  const ts = new Date().toISOString();
  const record = { level: normalized, event: name, ts };

  try {
    Object.assign(record, sanitizeFields(fields));
  } catch {
    // 字段本身坏掉时仍然输出核心字段，保证"发生了一次 X 事件"可被查询到。
  }
  // 核心字段不允许被 fields 覆盖（事件名/级别是查询主键）。
  record.level = normalized;
  record.event = name;
  record.ts = ts;

  try {
    console[WRITERS[normalized]](JSON.stringify(record));
  } catch {
    // 序列化或写日志失败：吞掉，业务继续。
  }

  writeAnalytics(env, record);
  return record;
}

export const logInfo = (event, fields, env) => log("info", event, fields, env);
export const logWarn = (event, fields, env) => log("warn", event, fields, env);
export const logError = (event, fields, env) => log("error", event, fields, env);

/**
 * Stable id for `wrangler tail` / log correlation: Cloudflare always sends `cf-ray`.
 * Falls back to a short random id so logs stay greppable outside Pages (tests, local dev).
 */
export function requestIdOf(request) {
  try {
    const ray = request?.headers?.get?.("cf-ray");
    if (typeof ray === "string" && ray.trim()) return ray.trim();
  } catch {
    // 不是真正的 Request 时忽略
  }
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID().slice(0, 8);
    }
  } catch {
    // ignore
  }
  return Math.random().toString(36).slice(2, 10).padEnd(8, "0");
}

/** 短错误描述：日志里只放 `name` / `message`，永远不放堆栈或响应体。 */
export function describeError(error) {
  if (error instanceof Error) return { name: error.name, message: truncate(error.message) };
  return { name: typeof error, message: truncate(error) };
}

function sanitizeFields(fields) {
  if (!fields || typeof fields !== "object") return {};
  const sanitized = {};
  const seen = new Set();
  for (const [key, value] of Object.entries(fields)) {
    sanitized[key] = isRedactedKey(key) ? "[redacted]" : sanitizeValue(value, 1, seen);
  }
  return sanitized;
}

function sanitizeValue(value, depth, seen) {
  if (value === null || value === undefined) return null;
  switch (typeof value) {
    case "string": return truncate(value);
    case "number": return Number.isFinite(value) ? value : String(value);
    case "boolean": return value;
    case "bigint": return String(value);
    case "function": return "[function]";
    case "symbol": return String(value);
    default: break;
  }
  if (value instanceof Error) return describeError(value);
  if (depth > MAX_DEPTH) return "[truncated-depth]";
  if (seen.has(value)) return "[circular]";

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.slice(0, MAX_ARRAY_ITEMS).map((entry) => sanitizeValue(entry, depth + 1, seen));
    }
    const sanitized = {};
    for (const [key, entry] of Object.entries(value).slice(0, MAX_OBJECT_KEYS)) {
      sanitized[key] = isRedactedKey(key) ? "[redacted]" : sanitizeValue(entry, depth + 1, seen);
    }
    return sanitized;
  } finally {
    // 只在当前路径上去重：同一个对象出现在兄弟节点时不应被误判成循环引用。
    seen.delete(value);
  }
}

function isRedactedKey(key) {
  return REDACTED_KEYS.has(String(key).toLocaleLowerCase());
}

function truncate(value) {
  const text = String(value);
  if (text.length <= MAX_STRING) return text;
  return `${text.slice(0, MAX_STRING)}…`;
}

function writeAnalytics(env, record) {
  const dataset = env?.ANALYTICS;
  if (!dataset || typeof dataset.writeDataPoint !== "function") return;
  try {
    dataset.writeDataPoint({
      indexes: [record.event],
      blobs: [record.level, record.event, String(record.requestId || "")],
      doubles: [Number(record.ms) || 0],
    });
  } catch {
    // Analytics Engine 是加分项：写不进去不能影响已被 console 记录的事实，更不能影响请求。
  }
}
