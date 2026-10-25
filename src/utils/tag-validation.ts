/**
 * 标签规则的前端副本 —— 与 `functions/api/images/[id].js` 的 `normalizeTags()` 对齐：
 * 最多 20 项、每项最多 30 个字符（按 code point 计）、trim + 大小写不敏感去重。
 * 前端先校验一次，用户不必等一次 400 才知道自己超限。
 */

export const MAX_TAGS = 20;
export const MAX_TAG_LENGTH = 30;

export type TagValidation =
  | { ok: true; tags: string[] }
  | { ok: false; error: string };

/** 编辑框里的标签分隔符：半角逗号、全角逗号、换行。 */
export function splitTagInput(value: string): string[] {
  return value.split(/[,，\n]/);
}

/** trim、丢弃空项、按大小写不敏感去重；保留首次出现的写法。 */
export function normalizeTags(entries: readonly string[]): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const tag = entry.trim();
    if (!tag) continue;
    const key = tag.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  return tags;
}

function tagLength(tag: string) {
  return Array.from(tag).length;
}

/** 校验一组标签，返回去重后的标签或一条中文错误提示。 */
export function validateTags(entries: readonly string[]): TagValidation {
  const tooLong = entries.map((entry) => entry.trim()).find((tag) => tagLength(tag) > MAX_TAG_LENGTH);
  if (tooLong) {
    return { ok: false, error: `单个标签最多 ${MAX_TAG_LENGTH} 个字符（"${tooLong}" 超长）。` };
  }
  const tags = normalizeTags(entries);
  if (tags.length > MAX_TAGS) {
    return { ok: false, error: `标签最多 ${MAX_TAGS} 个（当前 ${tags.length} 个）。` };
  }
  return { ok: true, tags };
}

/** 编辑框输入 → 校验结果。 */
export function parseTagInput(value: string): TagValidation {
  return validateTags(splitTagInput(value));
}
