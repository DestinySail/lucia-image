import { defineStore } from "pinia";
import type { ImageCollection, ImageItem, ImageVisibility } from "../types";
import {
  appendFailureMessage,
  canAttemptAppend,
  idleAppendRetry,
  registerAppendFailure,
  resetAppendRetry,
} from "../utils/gallery-append-retry";
import {
  canReuseGalleryList,
  mergeImagePage,
  releaseAuthenticatedThumbnails,
} from "../utils/gallery-loading";
import type { GalleryListDescriptor } from "../utils/gallery-loading";
import { invalidCursorRecovery, isInvalidCursorFailure } from "../utils/gallery-load-errors";
import { loginFailureMessage } from "../utils/login-error";
import { validateTags } from "../utils/tag-validation";
import { backfillSummaryMessage, shouldContinueBackfill } from "../utils/tag-backfill";

const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const SUPPORTED_IMAGE_TYPES = new Set(["image/avif", "image/gif", "image/jpeg", "image/png", "image/webp"]);
const SESSION_TOKEN_KEY = "lucia_admin_token";
const UPLOAD_BATCH_SIZE = 3;

export interface UploadProgressItem {
  id: string;
  name: string;
  progress: number;
  status: "pending" | "uploading" | "tagging" | "done" | "error";
  error?: string;
}

export interface ImageMetadataPatch {
  tags?: string[];
  collectionIds?: string[];
  visibility?: ImageVisibility;
  hidden?: boolean;
  share?: "rotate" | "revoke";
}

interface PendingUpload {
  clientId: string;
  file: File;
  progressItem: UploadProgressItem;
}

interface BatchUploadResult {
  ok: boolean;
  status: number;
  error?: string;
  images: Array<{ clientId: string; image: ImageItem; tagsWarning?: string | null }>;
  errors: Array<{ clientId: string; error: string }>;
}

export const useImagesStore = defineStore("images", {
  state: () => ({
    images: [] as ImageItem[],
    collections: [] as ImageCollection[],
    activeCollectionId: "",
    selectedId: null as string | null,
    loading: false,
    uploading: false,
    uploadProgressItems: [] as UploadProgressItem[],
    sessionImages: [] as ImageItem[],
    message: "请先登录管理后台。",
    adminToken: "",
    isAuthenticated: false,
    nextCursor: null as string | null,
    hasMoreImages: false,
    totalCount: 0,
    listDescriptor: null as GalleryListDescriptor | null,
    listStale: true,
    /** FE-9：append 失败退避状态（连续失败次数 + 下次允许重试的时间戳）。 */
    appendRetry: idleAppendRetry(),
  }),
  getters: {
    visibleImages(state): ImageItem[] {
      return state.images;
    },
    /** 连续失败达到上限，自动追加已暂停（视图用它避免误报“已全部加载”）。 */
    appendPaused(state): boolean {
      return state.appendRetry.exhausted;
    },
    selectedImage(state): ImageItem {
      return state.images.find((image) => image.id === state.selectedId) || state.images[0];
    },
  },
  actions: {
    select(id: string) {
      this.selectedId = id;
    },
    async login(password: string) {
      if (!password) {
        this.message = "请输入管理密码。";
        return;
      }

      const response = await fetch("/api/auth", {
        method: "POST",
        headers: { "x-admin-password": password },
      });

      // B-8 新契约：限流命中是 429 + Retry-After，不是"密码错误"。这里不动已有的登录态
      // （限流不是对凭据的判定），只把"过 N 秒再来"讲清楚。
      if (response.status === 429) {
        this.message = loginFailureMessage(429, response.headers.get("retry-after"));
        return;
      }

      const data = response.ok ? await response.json() : null;
      if (!data?.token) {
        sessionStorage.removeItem(SESSION_TOKEN_KEY);
        this.adminToken = "";
        this.isAuthenticated = false;
        this.message = loginFailureMessage(response.status, response.headers.get("retry-after"));
        return;
      }

      this.adminToken = data.token;
      sessionStorage.setItem(SESSION_TOKEN_KEY, data.token);
      this.listStale = true;
      this.isAuthenticated = true;
      // 不在这里 await loadImages：有列表直接进；无列表由 Gallery/Admin 的 mount/watch 拉
      if (this.images.length) {
        this.message = `共 ${this.totalCount || this.images.length} 张图片，已加载 ${this.images.length} 张。`;
      }
    },
    async restoreSession() {
      const wasAuthenticated = this.isAuthenticated;
      this.adminToken = sessionStorage.getItem(SESSION_TOKEN_KEY) || "";
      if (!this.adminToken) {
        this.isAuthenticated = false;
        if (wasAuthenticated) this.listStale = true;
        return;
      }
      try {
        const response = await fetch("/api/auth", { headers: { "x-admin-token": this.adminToken } });
        const data = response.ok ? await response.json() : null;
        this.isAuthenticated = data?.authenticated === true;
      } catch {
        this.isAuthenticated = false;
      }
      if (!this.isAuthenticated) {
        this.adminToken = "";
        sessionStorage.removeItem(SESSION_TOKEN_KEY);
      }
      if (wasAuthenticated !== this.isAuthenticated) this.listStale = true;
    },
    logout() {
      releaseAuthenticatedThumbnails(this.images);
      sessionStorage.removeItem(SESSION_TOKEN_KEY);
      this.adminToken = "";
      this.isAuthenticated = false;
      this.uploading = false;
      this.uploadProgressItems = [];
      this.sessionImages = [];
      this.collections = [];
      this.activeCollectionId = "";
      this.listStale = true;
      this.message = "已退出管理后台。";
    },
    async loadImages(options?: { append?: boolean; preferredId?: string; search?: string; reuse?: boolean }) {
      const append = options?.append ?? false;
      const preferredId = options?.preferredId;
      const search = (options?.search || "").trim();
      const descriptor = {
        authenticated: this.isAuthenticated,
        collectionId: this.activeCollectionId,
        search,
      };
      if (!append && options?.reuse && canReuseGalleryList(this.listDescriptor, descriptor, this.listStale)) {
        if (preferredId) this.selectedId = preferredId;
        return;
      }
      // FE-9：失败退避窗口内（或连续失败已到上限）不再发 append 请求，
      // 避免触底时静默地反复重试同一个坏请求。
      if (append && !canAttemptAppend(this.appendRetry, Date.now())) return;

      this.loading = true;
      try {
        const params = new URLSearchParams();
        params.set("limit", "24");
        if (append && this.nextCursor) params.set("cursor", this.nextCursor);
        if (search) params.set("search", search);
        if (this.activeCollectionId) params.set("collection", this.activeCollectionId);

        const response = await fetch(`/api/images?${params}`, {
          headers: this.adminToken ? { "x-admin-token": this.adminToken } : {},
        });
        const data = await response.json().catch(() => ({}));
        if (response.status === 401) {
          this.logout();
          return;
        }
        // B-15 新契约：cursor 指向的图已被删除/过滤 → 列表快照过期，不是网络故障。
        // 已加载的页仍然有效，所以不自动重载第 1 页（会替换内容并拽回顶部），只提示刷新。
        if (isInvalidCursorFailure(response.status, data.error)) {
          const recovery = invalidCursorRecovery();
          this.listStale = recovery.listStale;
          this.hasMoreImages = recovery.hasMoreImages;
          this.appendRetry = recovery.appendRetry;
          this.message = recovery.message;
          return;
        }
        if (!response.ok || !Array.isArray(data.images)) throw new Error(data.error || "Load failed");

        if (!append) {
          releaseAuthenticatedThumbnails(this.images);
          this.selectedId = preferredId || data.images[0]?.id || "";
          this.listDescriptor = descriptor;
        }
        this.images = mergeImagePage(this.images, data.images, append);
        this.listStale = false;
        // 成功拿到一页就恢复自动追加（也把失败退避清零）。
        this.appendRetry = resetAppendRetry();

        this.nextCursor = data.cursor;
        this.hasMoreImages = data.hasMore;
        this.totalCount = data.total || this.images.length;

        if (search) {
          this.message = data.images.length
            ? `搜索 ${search}：共 ${this.totalCount} 张匹配。`
            : `未找到匹配 "${search}" 的图片。`;
        } else {
          const collection = this.collections.find((item) => item.id === this.activeCollectionId);
          this.message = this.images.length
            ? `${collection ? `合集“${collection.name}”：` : ""}共 ${this.totalCount} 张图片，已加载 ${this.images.length} 张。`
            : collection
              ? `合集“${collection.name}”暂无图片。`
              : this.isAuthenticated ? "图库中暂无图片。" : "暂无公开图片。";
        }
      } catch {
        if (!append) {
          this.appendRetry = resetAppendRetry();
          releaseAuthenticatedThumbnails(this.images);
          this.images = [];
          this.selectedId = preferredId || "";
          this.listStale = true;
          this.message = "图片加载失败，请稍后重试。";
        } else {
          // FE-9：append 失败不再静默——退避 + 中文提示；连续失败到上限时暂停自动追加，
          // 等用户刷新列表（一次成功的整页加载会恢复 hasMore）。
          this.appendRetry = registerAppendFailure(this.appendRetry, Date.now());
          this.hasMoreImages = !this.appendRetry.exhausted && this.hasMoreImages;
          this.message = appendFailureMessage(this.appendRetry);
        }
      } finally {
        this.loading = false;
      }
    },
    async backfillMissingTags() {
      if (!this.isAuthenticated || !this.images.some((image) => !image.tags?.length)) return;

      this.message = "正在给旧图片补标签。";
      let totalUpdated = 0;
      let totalSkipped = 0;
      let totalFailed = 0;
      let cursor: string | null = null;

      for (let batch = 0; batch < 20; batch += 1) {
        let response: Response;
        try {
          response = await fetch("/api/tags/backfill", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-admin-token": this.adminToken,
            },
            body: JSON.stringify({ limit: 5, cursor }),
          });
        } catch {
          this.message = `已补 ${totalUpdated} 张，网络中断后暂停。`;
          return;
        }

        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          this.message = response.status === 401
            ? "登录已失效，请重新登录。"
            : data.error || "旧图片补标签失败。";
          if (response.status === 401) this.logout();
          return;
        }

        totalUpdated += Number(data.updated) || 0;
        totalSkipped += Number(data.skipped) || 0;
        totalFailed += Number(data.failed) || 0;
        cursor = typeof data.cursor === "string" ? data.cursor : null;
        // B-1 之后一批可能整页被跳过（管理员并发改了 ACL / 已有标签）：updated 为 0
        // 但 skipped 说明游标真的推进了，不能当成"没有进展"提前结束。
        if (!shouldContinueBackfill({
          updated: Number(data.updated) || 0,
          skipped: Number(data.skipped) || 0,
          remaining: data.remaining === true,
        })) break;

        this.message = `正在给旧图片补标签，已补 ${totalUpdated} 张。`;
      }

      if (totalUpdated) await this.loadImages();
      this.message = backfillSummaryMessage(totalUpdated, totalSkipped, totalFailed);
    },
    async uploadUrls(urls: string[]) {
      const lines = urls
        .map((line) => line.trim())
        .filter(isHttpUrl);

      if (!lines.length) {
        this.message = "请输入有效的图片链接（http 开头）。";
        return;
      }

      if (!this.isAuthenticated) {
        this.message = "请先登录管理后台。";
        return;
      }

      const batchId = crypto.randomUUID();
      this.uploading = true;
      this.uploadProgressItems = lines.map((url, index) => ({
        id: `${batchId}-${index}`,
        name: extractFilename(url),
        progress: 0,
        status: "pending" as const,
      }));

      let aborted = false;
      try {
        for (let start = 0; start < lines.length && !aborted; start += UPLOAD_BATCH_SIZE) {
          const pending = (await Promise.all(lines.slice(start, start + UPLOAD_BATCH_SIZE).map(async (url, offset) => {
            const progressItem = this.uploadProgressItems[start + offset];
            progressItem.status = "uploading";
            try {
              const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
              if (!response.ok) throw new Error(`HTTP ${response.status}`);
              const declaredSize = Number(response.headers.get("content-length"));
              if (declaredSize > MAX_IMAGE_BYTES) throw new Error("图片超过 25MB");
              const blob = await readLimitedBlob(response, MAX_IMAGE_BYTES);
              if (!SUPPORTED_IMAGE_TYPES.has(blob.type)) throw new Error("不支持此图片格式");
              return {
                clientId: progressItem.id,
                file: new File([blob], progressItem.name, { type: blob.type }),
                progressItem,
              };
            } catch (e: unknown) {
              const message = e instanceof Error ? e.message : "下载失败";
              progressItem.status = "error";
              progressItem.error = message.includes("Timeout") || message.includes("timed out") ? "下载超时" : message;
              return null;
            }
          }))).filter((item): item is PendingUpload => item !== null);

          if (!pending.length) continue;
          const result = await uploadImageBatch(pending, this.adminToken);
          if (result.status === 401) {
            aborted = true;
            this.logout();
            break;
          }
          applyBatchResult(pending, result, (image) => this.prependImage(image));
        }
      } finally {
        this.uploading = false;
      }

      if (aborted) {
        this.message = "登录已失效，请重新登录。";
        return;
      }
      const errCount = this.uploadProgressItems.filter((i) => i.status === "error").length;
      const okCount = this.uploadProgressItems.filter((i) => i.status === "done").length;
      this.message = `转存完成：${okCount} 条成功${errCount ? `，${errCount} 条失败` : ""}。`;
      setTimeout(() => {
        this.uploadProgressItems = this.uploadProgressItems.filter((item) => !!item.error);
      }, 700);
    },
    async uploadFiles(files: File[]) {
      const imageFiles = files.filter((file) => SUPPORTED_IMAGE_TYPES.has(file.type) && file.size <= MAX_IMAGE_BYTES);
      const unsupportedCount = files.filter((file) => !SUPPORTED_IMAGE_TYPES.has(file.type)).length;
      const oversizedCount = files.filter((file) => SUPPORTED_IMAGE_TYPES.has(file.type) && file.size > MAX_IMAGE_BYTES).length;
      const skippedUploadSummary = [
        unsupportedCount ? `${unsupportedCount} 个格式不支持` : "",
        oversizedCount ? `${oversizedCount} 个超过 25MB` : "",
      ].filter(Boolean).join("，");
      if (!imageFiles.length) {
        this.message = skippedUploadSummary || "请选择图片文件。";
        return;
      }

      if (!this.isAuthenticated) {
        this.message = "请先登录管理后台。";
        return;
      }

      const batchId = crypto.randomUUID();
      this.uploading = true;
      this.uploadProgressItems = imageFiles.map((file, index) => ({
        id: `${batchId}-${index}`,
        name: file.name,
        progress: 0,
        status: "pending",
      }));
      let aborted = false;
      try {
        for (let start = 0; start < imageFiles.length && !aborted; start += UPLOAD_BATCH_SIZE) {
          const pending = imageFiles.slice(start, start + UPLOAD_BATCH_SIZE).map((file, offset) => {
            const progressItem = this.uploadProgressItems[start + offset];
            progressItem.status = "uploading";
            return { clientId: progressItem.id, file, progressItem };
          });
          const result = await uploadImageBatch(pending, this.adminToken);
          if (result.status === 401) {
            aborted = true;
            this.logout();
            break;
          }
          applyBatchResult(pending, result, (image) => this.prependImage(image));
        }
      } finally {
        this.uploading = false;
      }

      if (aborted) return;
      const errCount = this.uploadProgressItems.filter((item) => item.status === "error").length;
      const okCount = this.uploadProgressItems.filter((item) => item.status === "done").length;
      this.message = `上传完成：${okCount} 张成功${errCount ? `，${errCount} 张失败` : ""}${skippedUploadSummary ? `；已跳过：${skippedUploadSummary}` : ""}。`;
      setTimeout(() => {
        this.uploadProgressItems = this.uploadProgressItems.filter((item) => !!item.error);
      }, 700);
    },
    /** 上传成功后本地插入，避免再拉一遍列表 */
    prependImage(image: ImageItem) {
      releaseAuthenticatedThumbnails(this.images.filter((item) => item.id === image.id));
      this.sessionImages = [image, ...this.sessionImages.filter((item) => item.id !== image.id)];
      const rootDescriptor = { authenticated: true, collectionId: "", search: "" };
      if (canReuseGalleryList(this.listDescriptor, rootDescriptor, this.listStale)) {
        const existed = this.images.some((item) => item.id === image.id);
        this.images = [image, ...this.images.filter((item) => item.id !== image.id)];
        if (!existed) this.totalCount += 1;
        if (!this.selectedId) this.selectedId = image.id;
      } else {
        this.listStale = true;
      }
    },
    clearSessionHistory() {
      this.sessionImages = [];
      this.uploadProgressItems = [];
    },
    async loadCollections() {
      if (!this.isAuthenticated) return;
      const response = await fetch("/api/collections", {
        headers: { "x-admin-token": this.adminToken },
      });
      if (response.status === 401) {
        this.logout();
        return;
      }
      const data = response.ok ? await response.json() : { collections: [] };
      this.collections = Array.isArray(data.collections) ? data.collections : [];
    },
    async setActiveCollection(id: string, search = "") {
      this.activeCollectionId = id;
      await this.loadImages({ search });
    },
    async createCollection(name: string, visibility: "private" | "public") {
      const response = await this.collectionRequest("POST", { name, visibility });
      if (!response?.collection) return false;
      this.collections = [...this.collections, response.collection];
      return true;
    },
    async updateCollection(id: string, name: string, visibility: "private" | "public") {
      const response = await this.collectionRequest("PATCH", { id, name, visibility });
      if (!response?.collection) return false;
      const collection = this.collections.find((item) => item.id === id);
      if (collection) Object.assign(collection, response.collection);
      for (const image of this.images) {
        if (image.collectionIds?.includes(id)) image.visibility = visibility;
      }
      return true;
    },
    async deleteCollection(id: string) {
      const response = await this.collectionRequest("DELETE", { id });
      if (!response?.ok) return false;
      this.collections = this.collections.filter((item) => item.id !== id);
      for (const image of this.images) {
        image.collectionIds = (image.collectionIds || []).filter((collectionId) => collectionId !== id);
      }
      if (this.activeCollectionId === id) this.activeCollectionId = "";
      return true;
    },
    async collectionRequest(method: "POST" | "PATCH" | "DELETE", body: object) {
      const response = await fetch("/api/collections", {
        method,
        headers: {
          "content-type": "application/json",
          "x-admin-token": this.adminToken,
        },
        body: JSON.stringify(body),
      });
      const data = await response.json().catch(() => ({}));
      if (response.status === 401) this.logout();
      if (!response.ok) {
        const messages: Record<string, string> = {
          "Collection already exists": "已存在同名合集。",
          "Collection visibility conflicts with another collection": "合集中的图片同时属于不同可见性的合集，无法更改。",
          "Invalid collection": "合集名称或可见性无效。",
          "Not found": "合集不存在或已被删除。",
          Unauthorized: "登录已失效，请重新登录。",
        };
        this.message = messages[data.error] || data.error || "合集操作失败。";
        return null;
      }
      return data;
    },
    async updateImageMetadata(id: string, patch: ImageMetadataPatch) {
      // 前端标签校验与后端 normalizeTags() 对齐：最多 20 项、每项最多 30 字。
      let payload = patch;
      if (payload.tags) {
        const validated = validateTags(payload.tags);
        if (!validated.ok) {
          this.message = validated.error;
          return false;
        }
        payload = { ...payload, tags: validated.tags };
      }
      let response: Response;
      try {
        response = await fetch(`/api/images/${id}`, {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            "x-admin-token": this.adminToken,
          },
          body: JSON.stringify(payload),
        });
      } catch {
        this.message = "网络异常，图片更新失败。";
        return false;
      }
      const data = await response.json().catch(() => ({}));
      if (response.status === 401) this.logout();
      if (!response.ok) {
        const messages: Record<string, string> = {
          "Collection visibility conflict": "所选合集的可见性不同，无法同时加入。",
          "Image visibility conflicts with collection": "图片可见性必须与合集一致。",
          "Image visibility is controlled by its collections": "图片可见性由所属合集控制。",
          "Remove image from collections before sharing": "请先将图片移出合集，再生成单图分享链接。",
          "Tags must contain at most 20 items of 30 characters": "标签最多 20 个，每个不超过 30 个字符。",
          "Invalid JSON body": "请求内容格式不正确。",
          "Invalid visibility": "可见性取值无效。",
          "Invalid hidden": "隐藏状态取值无效。",
          "Invalid share action": "分享操作无效。",
          "Invalid collectionIds": "所选合集无效。",
          "Unknown collection": "所选合集不存在。",
          "No supported fields": "没有可更新的字段。",
          "Not found": "图片不存在或已被删除。",
          Unauthorized: "登录已失效，请重新登录。",
        };
        this.message = messages[data.error] || data.error || "图片更新失败。";
        return false;
      }
      const image = this.images.find((item) => item.id === id);
      if (image) Object.assign(image, data.image);
      const sessionImage = this.sessionImages.find((item) => item.id === id);
      if (sessionImage) Object.assign(sessionImage, data.image);
      if ((this.listDescriptor?.search && payload.tags) ||
          (this.listDescriptor?.collectionId && payload.collectionIds)) {
        this.listStale = true;
      }
      return data;
    },
    async updateImagesSequential(updates: Array<{ id: string; patch: ImageMetadataPatch }>) {
      const failed: string[] = [];
      for (const [index, update] of updates.entries()) {
        this.message = `正在更新 ${index + 1}/${updates.length} 张图片。`;
        if (!(await this.updateImageMetadata(update.id, update.patch))) failed.push(update.id);
      }
      this.message = failed.length
        ? `已更新 ${updates.length - failed.length} 张，${failed.length} 张失败。`
        : `已更新 ${updates.length} 张图片。`;
      return failed;
    },
    async rotateShareLink(id: string) {
      const data = await this.updateImageMetadata(id, { share: "rotate" });
      if (!data?.shareToken) return null;
      return `${location.origin}/i/${encodeURIComponent(id)}?share=${encodeURIComponent(data.shareToken)}`;
    },
    async revokeShareLink(id: string) {
      return Boolean(await this.updateImageMetadata(id, { share: "revoke" }));
    },
    async deleteImage(id: string) {
      if (!this.isAuthenticated) {
        this.message = "请先登录管理后台。";
        return false;
      }

      const response = await fetch(`/api/images/${id}`, {
        method: "DELETE",
        headers: { "x-admin-token": this.adminToken },
      });

      if (!response.ok) {
        const data = await response.json();
        this.message = response.status === 401
          ? "登录已失效，请重新登录。"
          : data.error || "删除失败。";
        if (response.status === 401) this.logout();
        return false;
      }

      // 本地移除，不重拉列表
      releaseAuthenticatedThumbnails(this.images.filter((image) => image.id === id));
      this.sessionImages = this.sessionImages.filter((img) => img.id !== id);
      this.images = this.images.filter((img) => img.id !== id);
      this.totalCount = Math.max(0, this.totalCount - 1);
      if (this.selectedId === id) {
        this.selectedId = this.images[0]?.id || null;
      }
      this.message = "已删除。";
      return true;
    },
  },
});

function applyBatchResult(
  pending: PendingUpload[],
  result: BatchUploadResult,
  onUploaded: (image: ImageItem) => void,
) {
  const uploaded = new Map(result.images.map((item) => [item.clientId, item]));
  const failed = new Map(result.errors.map((item) => [item.clientId, item.error]));
  const successfulImages: ImageItem[] = [];

  for (const item of pending) {
    const success = uploaded.get(item.clientId);
    if (success) {
      item.progressItem.progress = 100;
      item.progressItem.status = "done";
      if (success.tagsWarning) item.progressItem.error = success.tagsWarning;
      successfulImages.push(success.image);
      continue;
    }
    item.progressItem.status = "error";
    item.progressItem.error = failed.get(item.clientId) || result.error || "上传失败";
  }
  for (const image of successfulImages.reverse()) onUploaded(image);
}

function extractFilename(url: string): string {
  try {
    const { pathname, searchParams, hostname } = new URL(url);
    const segments = pathname.split("/").filter(Boolean);
    const last = segments[segments.length - 1] || "";
    // 去掉查询参数粘连的情况（比如 /image.jpg?format=jpg）
    const name = last.includes("?") ? last.split("?")[0] : last;
    if (name && name.includes(".")) return name;
    // 尝试从查询参数找格式
    const format = searchParams.get("format");
    const ext = format || "jpg";
    return `${name || hostname.replaceAll(".", "-") || "image"}.${ext}`;
  } catch {
    return `image.jpg`;
  }
}

function isHttpUrl(value: string): boolean {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

async function readLimitedBlob(response: Response, maxBytes: number): Promise<Blob> {
  const contentType = (response.headers.get("content-type") || "").split(";", 1)[0].trim().toLowerCase();
  if (!response.body) {
    const blob = await response.blob();
    if (blob.size > maxBytes) throw new Error("图片超过 25MB");
    return new Blob([blob], { type: contentType || blob.type });
  }

  const reader = response.body.getReader();
  const chunks: BlobPart[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error("图片超过 25MB");
      }
      chunks.push(new Uint8Array(value));
    }
  } finally {
    reader.releaseLock();
  }
  return new Blob(chunks, { type: contentType });
}

function getImageSize(file: File) {
  return new Promise<{ width: number | ""; height: number | "" }>((resolve) => {
    const img = new Image();
    const done = (size: { width: number | ""; height: number | "" }) => {
      URL.revokeObjectURL(img.src);
      resolve(size);
    };
    img.onload = () => done({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => done({ width: "", height: "" });
    img.src = URL.createObjectURL(file);
  });
}

function createThumbnail(file: File) {
  return new Promise<Blob | null>((resolve) => {
    const img = new Image();
    img.onload = () => {
      const longest = Math.max(img.naturalWidth, img.naturalHeight);
      const scale = Math.min(1, 720 / longest);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const context = canvas.getContext("2d");
      if (!context) {
        URL.revokeObjectURL(img.src);
        console.warn(`[lucia-image] 无法获取 canvas context，文件: ${file.name}`);
        resolve(null);
        return;
      }
      context.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(img.src);
      canvas.toBlob((blob) => {
        if (!blob) console.warn(`[lucia-image] canvas.toBlob 返回空，文件: ${file.name}`);
        resolve(blob);
      }, "image/jpeg", 0.78);
    };
    img.onerror = () => {
      URL.revokeObjectURL(img.src);
      console.warn(`[lucia-image] 图片加载失败，无法生成缩略图，文件: ${file.name}`);
      resolve(null);
    };
    img.src = URL.createObjectURL(file);
  });
}

async function uploadImageBatch(pending: PendingUpload[], token: string) {
  const prepared = await Promise.all(pending.map(async (item) => {
    const [{ width, height }, thumbnail] = await Promise.all([
      getImageSize(item.file),
      createThumbnail(item.file),
    ]);
    return { ...item, width, height, thumbnail };
  }));

  return new Promise<BatchUploadResult>((resolve) => {
    const body = new FormData();
    body.set("manifest", JSON.stringify(prepared.map((item) => ({
      clientId: item.clientId,
      width: item.width,
      height: item.height,
    }))));
    prepared.forEach((item, index) => {
      body.set(`image-${index}`, item.file);
      if (item.thumbnail) body.set(`thumbnail-${index}`, item.thumbnail, "thumbnail.jpg");
    });

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/images");
    xhr.setRequestHeader("x-admin-token", token);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        const progress = Math.round((event.loaded / event.total) * 100);
        for (const item of pending) item.progressItem.progress = progress;
      }
    };
    xhr.onload = () => {
      let data: Partial<BatchUploadResult> = {};
      try {
        data = JSON.parse(xhr.responseText || "{}");
      } catch {
        data = {};
      }
      resolve({
        ok: xhr.status >= 200 && xhr.status < 300,
        status: xhr.status,
        error: data.error,
        images: Array.isArray(data.images) ? data.images : [],
        errors: Array.isArray(data.errors) ? data.errors : [],
      });
    };
    xhr.onerror = () => resolve({ ok: false, status: 0, error: "网络错误。", images: [], errors: [] });
    xhr.send(body);
  });
}
