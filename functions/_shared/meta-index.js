// ponytail: 聚合索引模块。所有图片元数据缓存在 meta/_index.json，list 接口只需 1 次 R2 GET。
// 上限：几千张图以内完全没问题，超过 1 万张考虑换 D1。
import { imageVisibility } from "./access.js";
import { isImageIndex, projectImage } from "./image-projection.js";
import { logError, logWarn } from "./log.js";

const INDEX_KEY = "meta/_index.json";
// C5: 索引元信息单独一个对象。meta/_index.json 仍是纯数组，readIndex / isImageIndex 行为不变。
const INDEX_STAMP_KEY = "meta/_index.stamp.json";
const COLLECTIONS_KEY = "collections/_index.json";

// ponytail: 防止同一 isolate 内并发 list 时重复全量扫 meta。
// 只服务 list 路径；commit（上传等）必须自己重新扫描，不能复用这里的在飞快照（B-2）。
let listBuild = null;

// ponytail: 同一 isolate 内的索引读写串行锁；跨 isolate 仍为 R2 last-write-wins，需要强一致时迁到 Durable Object / D1。
let indexWriteLock = Promise.resolve();

export async function withIndexLock(run) {
  const previous = indexWriteLock;
  /** @type {() => void} */
  let release = () => {};
  indexWriteLock = new Promise((resolve) => {
    release = () => resolve();
  });
  await previous;
  try {
    return await run();
  } finally {
    release();
  }
}

export async function readIndex(env) {
  try {
    const obj = await env.IMAGE_BUCKET.get(INDEX_KEY);
    if (!obj) return null;
    const data = await obj.json();
    return isImageIndex(data) ? data : null;
  } catch {
    return null;
  }
}

export async function writeIndex(env, items) {
  // ponytail: R2 没有 CAS；个人单管理员写入用 last-write-wins，并发写成为需求时迁到 Durable Object / D1。
  const written = await env.IMAGE_BUCKET.put(INDEX_KEY, JSON.stringify(items), {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
  });
  await writeIndexStamp(env, items.length);
  return written;
}

async function writeIndexStamp(env, count) {
  try {
    await env.IMAGE_BUCKET.put(INDEX_STAMP_KEY, JSON.stringify({ count, builtAt: new Date().toISOString() }), {
      httpMetadata: { contentType: "application/json; charset=utf-8" },
    });
  } catch (error) {
    // 元信息只用于漂移诊断；它的写失败不能让一次成功的索引写入看起来失败（否则调用方会去删好索引）。
    logError("index_write_fail", { kind: "stamp", message: "index stamp write failed", error }, env);
  }
}

/**
 * D3/C5: 索引漂移快照（**只读**，绝不触发重建）。
 * `/api/images?verify=1` 与 `/api/health` 共用这一份定义 —— 两处各写一份漂移定义，迟早会互相漂移。
 * `tagsMissing` 直接数索引条目：索引里本来就带 tags，所以这个数字是准的，且零额外读放大。
 */
export async function inspectIndexDrift(env) {
  const index = await readIndex(env);
  const indexIds = new Set((index || []).map((item) => item.id).filter((id) => typeof id === "string"));
  const metaIds = new Set((await listMetaKeys(env)).map((key) => key.slice("meta/".length, -".json".length)));
  const missing = [...metaIds].filter((id) => !indexIds.has(id)).sort();
  const extra = [...indexIds].filter((id) => !metaIds.has(id)).sort();
  const items = index || [];

  return {
    ok: Boolean(index) && !missing.length && !extra.length,
    indexPresent: Boolean(index),
    indexCount: indexIds.size,
    metaCount: metaIds.size,
    missing,
    extra,
    stamp: await readIndexStamp(env),
    tagsMissing: index ? items.filter((item) => !Array.isArray(item.tags) || !item.tags.length).length : null,
  };
}

/** 读取索引元信息（C5 漂移诊断用）。缺失或损坏返回 null，绝不触发重建。 */
export async function readIndexStamp(env) {
  try {
    const obj = await env.IMAGE_BUCKET.get(INDEX_STAMP_KEY);
    if (!obj) return null;
    const data = await obj.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    return {
      count: Number.isFinite(Number(data.count)) ? Number(data.count) : 0,
      builtAt: typeof data.builtAt === "string" ? data.builtAt : "",
    };
  } catch {
    return null;
  }
}

/**
 * Incrementally patch one index entry. Returns true when the index was updated.
 * Missing index / missing id → false (caller may delete INDEX_KEY to force rebuild).
 */
export async function patchIndexItem(env, id, patch) {
  if (!id || !patch || typeof patch !== "object") return false;
  return withIndexLock(async () => {
    await settleIndexBuild();
    const items = await readIndex(env);
    if (!items) return false;
    const idx = items.findIndex((item) => item.id === id);
    if (idx === -1) return false;
    Object.assign(items[idx], patch);
    await writeIndex(env, items);
    return true;
  });
}

/** 列出全部 meta 对象 key（分页），排除聚合索引与索引元信息。 */
export async function listMetaKeys(env) {
  const keys = [];
  let cursor;
  do {
    const listed = await env.IMAGE_BUCKET.list({
      prefix: "meta/",
      limit: 1000,
      ...(cursor ? { cursor } : {}),
    });
    for (const object of listed.objects) {
      if (object.key !== INDEX_KEY && object.key !== INDEX_STAMP_KEY && object.key.endsWith(".json")) {
        keys.push(object.key);
      }
    }
    cursor = listed.truncated ? listed.cursor : null;
  } while (cursor);
  return keys;
}

/**
 * 读取合集可见性映射（C4）。
 * - 合集索引整个不存在 = 还没有任何合集（collections.js 也把缺失当空数组）→ 返回空映射。
 * - 合集索引存在但读不出/结构损坏 → 返回 null，调用方保持 meta 原值：
 *   不能因为"读不到合集"就把图改成 private（会误伤公开图）。
 */
async function readCollectionVisibilities(env) {
  try {
    const object = await env.IMAGE_BUCKET.get(COLLECTIONS_KEY);
    if (!object) return new Map();
    const data = await object.json();
    if (!Array.isArray(data)) {
      logError("collections_index_invalid", {
        message: "collections index is not an array; keeping per-image visibility",
      }, env);
      return null;
    }
    const visibilities = new Map();
    for (const item of data) {
      if (typeof item?.id !== "string") continue;
      visibilities.set(item.id, item.visibility === "public" ? "public" : "private");
    }
    return visibilities;
  } catch (error) {
    logError("collections_index_read_failed", { message: "cannot read collections index", error }, env);
    return null;
  }
}

/**
 * C4: 合集成员的可见性由合集决定。返回 null = 无法判定或不属于任何现存合集 → 保持 meta 原值。
 * 指向已不存在合集的 id 被忽略（删除合集留下的悬挂成员不应把图永久锁成 private）。
 * 多个合集时任一 private 即 private：契约要求成员合集同可见性，违约时按更严格的一侧收敛。
 */
function deriveCollectionVisibility(meta, visibilities) {
  if (!visibilities) return null;
  const ids = Array.isArray(meta.collectionIds) ? meta.collectionIds.filter((id) => typeof id === "string") : [];
  const known = ids.filter((id) => visibilities.has(id));
  if (!known.length) return null;
  return known.some((id) => visibilities.get(id) === "private") ? "private" : "public";
}

/**
 * C4 自愈：把合集可见性写回 meta（ACL 真源），返回可用于投影的最新 meta。
 * 只改 visibility 一个字段，且写前重读最新 meta 重新判定 —— 不会把 tags / collectionIds /
 * shareTokenHash 回滚成扫描开始时的快照（B-1 同族问题）。没有漂移时不写，避免 list 路径写放大。
 */
async function healCollectionVisibility(env, key, meta, visibilities) {
  if (!visibilities) return meta;
  const derived = deriveCollectionVisibility(meta, visibilities);
  if (!derived || derived === imageVisibility(meta)) return meta;

  // 写前重读：期间管理员可能已经改过这张图，用最新内容重新判定后再决定是否落笔。
  const object = await env.IMAGE_BUCKET.get(key);
  if (!object) return meta;
  const latest = await object.json();
  if (!latest || typeof latest !== "object" || Array.isArray(latest) || typeof latest.id !== "string") {
    throw new Error("malformed metadata object");
  }
  const latestDerived = deriveCollectionVisibility(latest, visibilities);
  if (!latestDerived || latestDerived === imageVisibility(latest)) return latest;

  const previous = imageVisibility(latest);
  latest.visibility = latestDerived;
  delete latest.shareTokenHash;
  await env.IMAGE_BUCKET.put(key, JSON.stringify(latest), {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
  });
  // D2: 自愈必须留痕 —— 这是"漂移被系统自己修掉"的唯一信号。
  logWarn("index_visibility_healed", {
    imageId: latest.id,
    from: previous,
    to: latestDerived,
    message: "healed collection visibility",
  }, env);
  return latest;
}
/**
 * 读取并投影单条 meta。返回 { item } / {}（扫描期间被删掉，跳过）/ { failed: true }（读取失败）。
 * 任何读取或解析异常都必须上报给 collectIndexItems 去中止整次重建：静默丢项会写出一份
 * "通过 isImageIndex 但缺图" 的索引，readIndex 认为它有效 → 该图从所有列表永久消失（B-3）。
 */
async function readIndexEntry(env, key, visibilities) {
  try {
    const object = await env.IMAGE_BUCKET.get(key);
    if (!object) return {};
    const meta = await object.json();
    if (!meta || typeof meta !== "object" || Array.isArray(meta) || typeof meta.id !== "string") {
      throw new Error("malformed metadata object");
    }
    const healed = await healCollectionVisibility(env, key, meta, visibilities);
    return { item: projectImage(healed) };
  } catch (error) {
    // D2: 中止必须留痕，key 是关键（否则线上只知道"少了一张图"）。
    logError("index_rebuild_aborted", {
      key,
      message: "rebuild aborted, cannot read meta",
      error,
    }, env);
    return { failed: true };
  }
}

/**
 * C1 + C4: 扫描全部 meta 并投影成索引条目，**不写索引**。
 * 任一条读取失败 → 返回 null，调用方必须保留旧索引（绝不写入"缺项但合法"的索引）。
 * 与 rebuildIndex 分开是为了让 commit（上传）能拿到一份全新快照并只写一次索引：
 * 共享 list 路径的在飞 promise 会漏掉本批刚写入的 meta（B-2）。
 */
export async function collectIndexItems(env) {
  const keys = await listMetaKeys(env);
  const visibilities = await readCollectionVisibilities(env);
  // ponytail: 分批 GET，避免一次并发 200+ 打爆 R2；每批 40 在冷启动下通常 <2s。
  const batchSize = 40;
  const items = [];
  let skipped = 0;
  for (let i = 0; i < keys.length; i += batchSize) {
    const batch = keys.slice(i, i + batchSize);
    const part = await Promise.all(batch.map((key) => readIndexEntry(env, key, visibilities)));
    for (const entry of part) {
      if (entry.failed) return null;
      if (entry.item) items.push(entry.item);
      else skipped += 1;
    }
  }
  if (skipped) {
    logWarn("index_rebuild_skipped", {
      count: skipped,
      message: "rebuild skipped meta keys deleted during the scan",
    }, env);
  }

  items.sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime());
  return items;
}

/**
 * 从独立 meta 文件重建索引并 **await 写入** R2（list 路径专用，同一 isolate 内并发 list 只重建一次）。
 * 必须 await：Pages Function 返回后会掐掉未绑定 waitUntil 的后台 Promise，
 * 否则 meta/_index.json 永远写不进去，每次 list 都会全量扫 R2。
 * 返回 null 表示重建被中止（有 meta 读不出来）——此时旧索引保持原样，一个字节都没被覆盖。
 */
export async function rebuildIndex(env) {
  if (listBuild) return listBuild;

  listBuild = (async () => {
    const items = await collectIndexItems(env);
    if (!items) return null;
    try {
      await writeIndex(env, items);
    } catch (error) {
      // 索引写不进去的后果是"列表永远重建"，必须能在 tail 里看到（D2）。
      logError("index_write_fail", { kind: "rebuild", count: items.length, error }, env);
      throw error;
    }
    return items;
  })();

  try {
    return await listBuild;
  } finally {
    listBuild = null;
  }
}

/**
 * 等待 list 路径上正在进行的重建结束（本身不会触发重建）。
 * commit 在合并本批新图之前调用：那个更早开始的重建如果在我们之后才落盘，
 * 会把不含本批新图的快照写回索引（B-2 的症状之一）。
 */
export async function settleIndexBuild() {
  if (!listBuild) return;
  try {
    await listBuild;
  } catch {
    // list 路径的失败由它自己的调用方处理；提交方随后会自己重新扫描一次。
  }
}

export { INDEX_KEY, INDEX_STAMP_KEY };
