/**
 * B-1 修复后的 backfill 批次语义：一批里可能有图片因为"管理员并发改了 ACL / 已有标签"
 * 被 **跳过**（后端计 `skipped`），这类批次 `updated === 0` 但确实推进了游标。
 * 之前前端只看 `updated`，会把这种批次误判成"没有进展"而提前结束。
 */

export interface BackfillBatchResult {
  updated: number;
  skipped: number;
  remaining: boolean;
}

/** 这一批是否算有进展、值得再请求一次。 */
export function shouldContinueBackfill(batch: BackfillBatchResult): boolean {
  if (!batch.remaining) return false;
  return batch.updated > 0 || batch.skipped > 0;
}

/** 整轮结束后的中文小结；没有补到但有跳过时要说清原因，否则"已补 0 张"很费解。 */
export function backfillSummaryMessage(updated: number, skipped: number, failed: number): string {
  if (!updated && !failed && skipped) {
    return `本轮没有需要补标签的图片（${skipped} 张已跳过：已有标签或期间被修改）。`;
  }
  if (!failed) {
    return skipped ? `已补 ${updated} 张，${skipped} 张已跳过。` : `已补 ${updated} 张旧图片标签。`;
  }
  return `已补 ${updated} 张${skipped ? `，${skipped} 张已跳过` : ""}，${failed} 张失败。`;
}
