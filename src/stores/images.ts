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
  reconcileAuthenticatedThumbnails,
  releaseAuthenticatedThumbnails,
} from "../utils/gallery-loading";
import type { GalleryListDescriptor } from "../utils/gallery-loading";
import { invalidCursorRecovery, isInvalidCursorFailure } from "../utils/gallery-load-errors";
import { loginFailureMessage } from "../utils/login-error";
import { createLoadSequence } from "../utils/load-sequence";
import { hasUnexpiredTokenShape } from "../utils/session-token";
import { validateTags } from "../utils/tag-validation";
import { backfillSummaryMessage, shouldContinueBackfill } from "../utils/tag-backfill";

const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const SUPPORTED_IMAGE_TYPES = new Set(["image/avif", "image/gif", "image/jpeg", "image/png", "image/webp"]);
const SESSION_TOKEN_KEY = "lucia_admin_token";
const UPLOAD_BATCH_SIZE = 3;
const loadSeq = createLoadSequence();
let activeReplaceController: AbortController | null = null;
let activeAppendController: AbortController | null = null;
const failedUploadSources = new Map<string, { kind: "file"; file: File } | { kind: "url"; url: string }>();
let activeUploadCancel: (() => void) | null = null;
let uploadCancelled = false;
let uploadCleanupTimer: ReturnType<typeof setTimeout> | null = null;

function cancelUploadCleanupTimer() {
  if (uploadCleanupTimer !== null) {
    clearTimeout(uploadCleanupTimer);
    uploadCleanupTimer = null;
  }
}

export interface UploadProgressItem {
  id: string;
  name: string;
  progress: number;
  status: "pending" | "uploading" | "tagging" | "done" | "error";
  error?: string;
  retryable?: boolean;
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
    hasRetryableUploads(state): boolean {
      return state.uploadProgressItems.some((item) => item.status === "error" && Boolean(item.retryable));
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

      let response: Response;
      let data: { token?: string } | null = null;
      try {
        response = await fetch("/api/auth", {
          method: "POST",
          headers: { "x-admin-password": password },
        });

        // B-8 新契约：限流命中是 429 + Retry-After，不是"密码错误"。这里不动已有的登录态
        // （限流不是对凭据的判定），只把"过 N 秒再来"讲清楚。
        if (response.status === 429) {
          this.message = loginFailureMessage(429, response.headers.get("retry-after"));
          return;
        }

        data = response.ok ? await response.json() : null;
      } catch {
        this.message = "网络异常，登录失败，请稍后重试。";
        return;
      }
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
      const token = sessionStorage.getItem(SESSION_TOKEN_KEY) || "";
      const wasAuthenticated = this.isAuthenticated;
      if (!hasUnexpiredTokenShape(token)) {
        this.adminToken = "";
        sessionStorage.removeItem(SESSION_TOKEN_KEY);
        this.isAuthenticated = false;
        if (wasAuthenticated) this.listStale = true;
        return;
      }

      // 先同步恢复本地未过期会话，避免首屏挂载被 /api/auth 网络往返阻塞。
      this.adminToken = token;
      this.isAuthenticated = true;
      if (!wasAuthenticated) this.listStale = true;

      try {
        const response = await fetch("/api/auth", { headers: { "x-admin-token": token } });
        const data = response.ok ? await response.json().catch(() => null) : null;
        if (this.adminToken !== token) return;
        if (response.status === 401 || (response.ok && data?.authenticated !== true)) {
          this.logout();
          this.message = "登录已失效，请重新登录。";
        }
      } catch {
        // 断网抖动时保留当前会话，待业务 API 返回 401 时统一登出。
      }
    },
    logout() {
      activeReplaceController?.abort();
      activeReplaceController = null;
      activeAppendController?.abort();
      activeAppendController = null;
      uploadCancelled = true;
      activeUploadCancel?.();
      activeUploadCancel = null;
      failedUploadSources.clear();
      const invalidationSeq = loadSeq.beginReplace();
      loadSeq.finish(invalidationSeq);
      this.loading = false;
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
      const requestCursor = this.nextCursor;
      const requestDescriptor = {
        authenticated: this.isAuthenticated,
        collectionId: this.activeCollectionId,
        search,
      };
      if (!append && options?.reuse && canReuseGalleryList(this.listDescriptor, requestDescriptor, this.listStale)) {
        if (preferredId) this.selectedId = preferredId;
        return;
      }
      // FE-9：失败退避窗口内（或连续失败已到上限）不再发 append 请求，
      // 避免触底时静默地反复重试同一个坏请求。
      if (append && !canAttemptAppend(this.appendRetry, Date.now())) return;

      const controller = new AbortController();
      let seq: number;
      if (append) {
        activeAppendController = controller;
        seq = loadSeq.beginAppend();
      } else {
        activeReplaceController?.abort();
        activeAppendController?.abort();
        activeReplaceController = controller;
        seq = loadSeq.beginReplace();
      }

      this.loading = true;
      try {
        const params = new URLSearchParams();
        params.set("limit", "24");
        if (append && requestCursor) params.set("cursor", requestCursor);
        if (requestDescriptor.search) params.set("search", requestDescriptor.search);
        if (requestDescriptor.collectionId) params.set("collection", requestDescriptor.collectionId);

        const response = await fetch(`/api/images?${params}`, {
          headers: this.adminToken ? { "x-admin-token": this.adminToken } : {},
          signal: controller.signal,
        });
        const data = await response.json().catch(() => ({}));
        if (!loadSeq.isCurrent(seq)) return;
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
          this.selectedId = preferredId || data.images[0]?.id || "";
          this.listDescriptor = requestDescriptor;
          // 先让 Pinia 完成新数组响应式包装，再按代理引用转移缩略图登记项，避免 Registry 键失配。
          const previousImages = this.images;
          this.images = mergeImagePage(previousImages, data.images, append);
          reconcileAuthenticatedThumbnails(previousImages, this.images);
        } else {
          this.images = mergeImagePage(this.images, data.images, append);
        }
        this.listStale = false;
        // 成功拿到一页就恢复自动追加（也把失败退避清零）。
        this.appendRetry = resetAppendRetry();

        this.nextCursor = data.cursor;
        this.hasMoreImages = data.hasMore;
        this.totalCount = data.total || this.images.length;

        if (requestDescriptor.search) {
          this.message = data.images.length
            ? `搜索 ${requestDescriptor.search}：共 ${this.totalCount} 张匹配。`
            : `未找到匹配 "${requestDescriptor.search}" 的图片。`;
        } else {
          const collection = this.collections.find((item) => item.id === requestDescriptor.collectionId);
          this.message = this.images.length
            ? `${collection ? `合集“${collection.name}”：` : ""}共 ${this.totalCount} 张图片，已加载 ${this.images.length} 张。`
            : collection
              ? `合集“${collection.name}”暂无图片。`
              : this.isAuthenticated ? "图库中暂无图片。" : "暂无公开图片。";
        }
      } catch {
        if (!loadSeq.isCurrent(seq)) return;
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
        if (append) {
          if (activeAppendController === controller) activeAppendController = null;
        } else if (activeReplaceController === controller) {
          activeReplaceController = null;
        }
        if (!loadSeq.finish(seq)) this.loading = false;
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
    async uploadUrls(urls: string[], options?: { appendProgress?: boolean }) {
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

      cancelUploadCleanupTimer();
      uploadCancelled = false;
      const batchAbortController = new AbortController();
      const cancelCurrent = () => batchAbortController.abort();
      activeUploadCancel = cancelCurrent;
      const appendProgress = Boolean(options?.appendProgress);
      if (!appendProgress) failedUploadSources.clear();
      const batchId = crypto.randomUUID();
      const batchItems: UploadProgressItem[] = lines.map((url, index) => {
        const id = `${batchId}-${index}`;
        failedUploadSources.set(id, { kind: "url", url });
        return {
          id,
          name: extractFilename(url),
          progress: 0,
          status: "pending" as const,
        };
      });
      const batchIds = new Set(batchItems.map((item) => item.id));
      const baseIndex = appendProgress ? this.uploadProgressItems.length : 0;
      this.uploading = true;
      this.uploadProgressItems = appendProgress
        ? [...this.uploadProgressItems, ...batchItems]
        : batchItems;

      let aborted = false;
      try {
        for (let start = 0; start < lines.length && !aborted && !batchAbortController.signal.aborted; start += UPLOAD_BATCH_SIZE) {
          const pending = (await Promise.all(lines.slice(start, start + UPLOAD_BATCH_SIZE).map(async (url, offset) => {
            const progressItem = this.uploadProgressItems[baseIndex + start + offset];
            progressItem.status = "uploading";
            try {
              const response = await fetch(url, {
                signal: AbortSignal.any([AbortSignal.timeout(30_000), batchAbortController.signal]),
              });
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
              progressItem.error = batchAbortController.signal.aborted
                ? "已取消"
                : message.includes("Timeout") || message.includes("timed out")
                  ? "下载超时"
                  : message;
              progressItem.retryable = true;
              return null;
            }
          }))).filter((item): item is PendingUpload => item !== null);

          if (batchAbortController.signal.aborted) break;
          if (!pending.length) continue;
          const result = await uploadImageBatch(pending, this.adminToken, batchAbortController.signal);
          if (result.status === 401) {
            aborted = true;
            this.logout();
            break;
          }
          if (batchAbortController.signal.aborted && !result.images.length) break;
          applyBatchResult(pending, result, (image) => this.prependImage(image));
        }
      } finally {
        if (activeUploadCancel === cancelCurrent) {
          activeUploadCancel = null;
          this.uploading = false;
        }
      }

      if (aborted) {
        this.message = "登录已失效，请重新登录。";
        return;
      }
      if (batchAbortController.signal.aborted) return;
      const errCount = this.uploadProgressItems.filter((i) => i.status === "error").length;
      const okCount = this.uploadProgressItems.filter((i) => i.status === "done").length;
      this.message = `转存完成：${okCount} 条成功${errCount ? `，${errCount} 条失败` : ""}。`;
      uploadCleanupTimer = setTimeout(() => {
        uploadCleanupTimer = null;
        this.uploadProgressItems = this.uploadProgressItems.filter((item) => !batchIds.has(item.id) || !!item.error);
      }, 700);
    },
    async uploadFiles(files: File[], options?: { appendProgress?: boolean }) {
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

      cancelUploadCleanupTimer();
      uploadCancelled = false;
      const batchAbortController = new AbortController();
      const cancelCurrent = () => batchAbortController.abort();
      activeUploadCancel = cancelCurrent;
      const appendProgress = Boolean(options?.appendProgress);
      if (!appendProgress) failedUploadSources.clear();
      const batchId = crypto.randomUUID();
      const batchItems: UploadProgressItem[] = imageFiles.map((file, index) => {
        const id = `${batchId}-${index}`;
        failedUploadSources.set(id, { kind: "file", file });
        return {
          id,
          name: file.name,
          progress: 0,
          status: "pending",
        };
      });
      const batchIds = new Set(batchItems.map((item) => item.id));
      const baseIndex = appendProgress ? this.uploadProgressItems.length : 0;
      this.uploading = true;
      this.uploadProgressItems = appendProgress
        ? [...this.uploadProgressItems, ...batchItems]
        : batchItems;
      let aborted = false;
      try {
        for (let start = 0; start < imageFiles.length && !aborted && !batchAbortController.signal.aborted; start += UPLOAD_BATCH_SIZE) {
          const pending = imageFiles.slice(start, start + UPLOAD_BATCH_SIZE).map((file, offset) => {
            const progressItem = this.uploadProgressItems[baseIndex + start + offset];
            progressItem.status = "uploading";
            return { clientId: progressItem.id, file, progressItem };
          });
          const result = await uploadImageBatch(pending, this.adminToken, batchAbortController.signal);
          if (result.status === 401) {
            aborted = true;
            this.logout();
            break;
          }
          if (batchAbortController.signal.aborted && !result.images.length) break;
          applyBatchResult(pending, result, (image) => this.prependImage(image));
        }
      } finally {
        if (activeUploadCancel === cancelCurrent) {
          activeUploadCancel = null;
          this.uploading = false;
        }
      }

      if (aborted || batchAbortController.signal.aborted) return;
      const errCount = this.uploadProgressItems.filter((item) => item.status === "error").length;
      const okCount = this.uploadProgressItems.filter((item) => item.status === "done").length;
      this.message = `上传完成：${okCount} 张成功${errCount ? `，${errCount} 张失败` : ""}${skippedUploadSummary ? `；已跳过：${skippedUploadSummary}` : ""}。`;
      uploadCleanupTimer = setTimeout(() => {
        uploadCleanupTimer = null;
        this.uploadProgressItems = this.uploadProgressItems.filter((item) => !batchIds.has(item.id) || !!item.error);
      }, 700);
    },
    cancelUpload() {
      if (!this.uploading) return;
      uploadCancelled = true;
      activeUploadCancel?.();
      for (const item of this.uploadProgressItems) {
        if (item.status === "pending" || item.status === "uploading") {
          item.status = "error";
          item.error = "已取消";
          item.retryable = true;
        }
      }
      this.uploading = false;
      this.message = "上传已取消。";
    },
    async retryFailedUploads() {
      if (this.uploading || !this.isAuthenticated) return;
      const retryItems = this.uploadProgressItems.filter(
        (item) => item.status === "error" && item.retryable && failedUploadSources.has(item.id),
      );
      if (!retryItems.length) return;

      const retryIds = new Set(retryItems.map((item) => item.id));
      const files: File[] = [];
      const urls: string[] = [];
      for (const item of retryItems) {
        const source = failedUploadSources.get(item.id);
        failedUploadSources.delete(item.id);
        if (!source) continue;
        if (source.kind === "file") files.push(source.file);
        else urls.push(source.url);
      }
      this.uploadProgressItems = this.uploadProgressItems.filter((item) => !retryIds.has(item.id));

      if (files.length) await this.uploadFiles(files);
      if (urls.length && !uploadCancelled) {
        await this.uploadUrls(urls, { appendProgress: Boolean(files.length) });
      }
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
      failedUploadSources.clear();
      this.sessionImages = [];
      this.uploadProgressItems = [];
    },
    async loadCollections() {
      if (!this.isAuthenticated) return;
      try {
        const response = await fetch("/api/collections", {
          headers: { "x-admin-token": this.adminToken },
        });
        if (response.status === 401) {
          this.logout();
          return;
        }
        const data = response.ok ? await response.json() : { collections: [] };
        this.collections = Array.isArray(data.collections) ? data.collections : [];
      } catch {
        this.message = "网络异常，合集列表加载失败。";
      }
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
      let response: Response;
      try {
        response = await fetch("/api/collections", {
          method,
          headers: {
            "content-type": "application/json",
            "x-admin-token": this.adminToken,
          },
          body: JSON.stringify(body),
        });
      } catch {
        this.message = "网络异常，合集操作失败。";
        return null;
      }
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
          "Use share rotate to enable unlisted visibility": "请使用“生成分享链接”切换为仅链接可见。",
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

      let response: Response;
      try {
        response = await fetch(`/api/images/${id}`, {
          method: "DELETE",
          headers: { "x-admin-token": this.adminToken },
        });
      } catch {
        this.message = "网络异常，删除失败。";
        return false;
      }

      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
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
      item.progressItem.retryable = false;
      failedUploadSources.delete(item.clientId);
      if (success.tagsWarning) item.progressItem.error = success.tagsWarning;
      successfulImages.push(success.image);
      continue;
    }
    item.progressItem.status = "error";
    item.progressItem.error = failed.get(item.clientId) || result.error || "上传失败";
    item.progressItem.retryable = true;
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

interface PreparedImageMedia {
  width: number | "";
  height: number | "";
  thumbnail: Blob | null;
  thumbnailName: string;
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), type, quality);
  });
}

function prepareImageMedia(file: File): Promise<PreparedImageMedia> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    let revoked = false;
    const release = () => {
      if (revoked) return;
      revoked = true;
      URL.revokeObjectURL(objectUrl);
    };

    img.onload = async () => {
      const width = img.naturalWidth;
      const height = img.naturalHeight;
      try {
        const longest = Math.max(width, height);
        if (!longest) {
          release();
          resolve({ width: "", height: "", thumbnail: null, thumbnailName: "" });
          return;
        }
        const scale = Math.min(1, 720 / longest);
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        const context = canvas.getContext("2d");
        if (!context) {
          release();
          console.warn(`[lucia-image] 无法获取 canvas context，文件: ${file.name}`);
          resolve({ width, height, thumbnail: null, thumbnailName: "" });
          return;
        }
        context.drawImage(img, 0, 0, canvas.width, canvas.height);
        release();

        const webpBlob = await canvasToBlob(canvas, "image/webp", 0.8);
        if (webpBlob && webpBlob.type === "image/webp") {
          resolve({ width, height, thumbnail: webpBlob, thumbnailName: "thumbnail.webp" });
          return;
        }

        const whiteCanvas = document.createElement("canvas");
        whiteCanvas.width = canvas.width;
        whiteCanvas.height = canvas.height;
        const whiteContext = whiteCanvas.getContext("2d");
        if (!whiteContext) {
          console.warn(`[lucia-image] 无法获取 JPEG 回退 canvas context，文件: ${file.name}`);
          resolve({ width, height, thumbnail: null, thumbnailName: "" });
          return;
        }
        whiteContext.fillStyle = "#ffffff";
        whiteContext.fillRect(0, 0, whiteCanvas.width, whiteCanvas.height);
        whiteContext.drawImage(canvas, 0, 0);
        const jpegBlob = await canvasToBlob(whiteCanvas, "image/jpeg", 0.78);
        if (!jpegBlob) console.warn(`[lucia-image] canvas.toBlob 返回空，文件: ${file.name}`);
        resolve({ width, height, thumbnail: jpegBlob, thumbnailName: jpegBlob ? "thumbnail.jpg" : "" });
      } catch {
        release();
        resolve({ width: width || "", height: height || "", thumbnail: null, thumbnailName: "" });
      }
    };
    img.onerror = () => {
      release();
      console.warn(`[lucia-image] 图片加载失败，无法生成缩略图，文件: ${file.name}`);
      resolve({ width: "", height: "", thumbnail: null, thumbnailName: "" });
    };
    img.src = objectUrl;
  });
}

async function uploadImageBatch(pending: PendingUpload[], token: string, signal: AbortSignal) {
  const prepared = await Promise.all(pending.map(async (item) => {
    const media = await prepareImageMedia(item.file);
    return { ...item, ...media };
  }));
  if (signal.aborted) {
    return { ok: false, status: 0, error: "已取消上传。", images: [], errors: [] };
  }
  const fileWeights = pending.map((item) => Math.max(1, item.file.size));
  const totalBytes = fileWeights.reduce((sum, weight) => sum + weight, 0);

  return new Promise<BatchUploadResult>((resolve) => {
    const body = new FormData();
    body.set("manifest", JSON.stringify(prepared.map((item) => ({
      clientId: item.clientId,
      width: item.width,
      height: item.height,
    }))));
    prepared.forEach((item, index) => {
      body.set(`image-${index}`, item.file);
      if (item.thumbnail) body.set(`thumbnail-${index}`, item.thumbnail, item.thumbnailName);
    });

    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    xhr.open("POST", "/api/images");
    xhr.setRequestHeader("x-admin-token", token);
    xhr.timeout = 120_000;
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || event.total <= 0) return;
      const ratio = Math.min(1, Math.max(0, event.loaded / event.total));
      const uploaded = ratio * totalBytes;
      let offset = 0;
      pending.forEach((item, index) => {
        const weight = fileWeights[index];
        item.progressItem.progress = Math.round(Math.min(1, Math.max(0, (uploaded - offset) / weight)) * 100);
        offset += weight;
      });
    };
    xhr.onload = () => {
      cleanup();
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
    xhr.ontimeout = () => {
      cleanup();
      resolve({ ok: false, status: 0, error: "上传超时，请重试。", images: [], errors: [] });
    };
    xhr.onerror = () => {
      cleanup();
      resolve({ ok: false, status: 0, error: "网络错误。", images: [], errors: [] });
    };
    xhr.onabort = () => {
      cleanup();
      resolve({ ok: false, status: 0, error: "已取消上传。", images: [], errors: [] });
    };
    signal.addEventListener("abort", onAbort, { once: true });
    xhr.send(body);
  });
}
