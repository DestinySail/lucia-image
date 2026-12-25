export interface GalleryLoadState {
  isIntersecting: boolean;
  hasMore: boolean;
  loading: boolean;
  scrollingDown: boolean;
}

export interface AuthenticatedThumbnailOwner {
  authenticatedThumbnailUrl?: string;
}

export interface GalleryListDescriptor {
  authenticated: boolean;
  collectionId: string;
  search: string;
}

/** Max simultaneous authenticated thumbnail object URLs (LRU). */
export const AUTH_THUMB_LIMIT = 40;
/** Max simultaneous authenticated thumbnail network requests. */
export const AUTH_THUMB_CONCURRENCY = 6;

// Insertion order = least-recently-used → most-recently-used.
const authenticatedThumbRegistry = new Map<AuthenticatedThumbnailOwner, string>();
interface ThumbnailJob {
  controller: AbortController;
  promise: Promise<string | undefined>;
  subscribers: Set<{ signal: AbortSignal; abort: () => void }>;
  settled: boolean;
}
interface QueuedThumbnailTask {
  signal: AbortSignal;
  run: () => Promise<string | undefined>;
  resolve: (value: string | undefined) => void;
  reject: (reason?: unknown) => void;
}
const authenticatedThumbJobs = new Map<AuthenticatedThumbnailOwner, ThumbnailJob>();
const authenticatedThumbQueue: QueuedThumbnailTask[] = [];
let activeAuthenticatedThumbRequests = 0;

export function shouldLoadMore(state: GalleryLoadState) {
  return state.isIntersecting && state.hasMore && !state.loading && state.scrollingDown;
}

export function createGalleryLoadGate() {
  let isIntersecting = false;
  return {
    updateIntersection(value: boolean) {
      isIntersecting = value;
    },
    shouldLoad(state: Omit<GalleryLoadState, "isIntersecting">) {
      return shouldLoadMore({ ...state, isIntersecting });
    },
  };
}

export function mergeImagePage<T>(current: T[], next: T[], append: boolean) {
  return append ? [...current, ...next] : next;
}

export function canReuseGalleryList(
  current: GalleryListDescriptor | null,
  requested: GalleryListDescriptor,
  stale: boolean,
) {
  return !stale && current?.authenticated === requested.authenticated &&
    current.collectionId === requested.collectionId && current.search === requested.search;
}

function touchAuthenticatedThumbnail(image: AuthenticatedThumbnailOwner, url: string) {
  authenticatedThumbRegistry.delete(image);
  authenticatedThumbRegistry.set(image, url);

  while (authenticatedThumbRegistry.size > AUTH_THUMB_LIMIT) {
    const oldest = authenticatedThumbRegistry.keys().next().value as AuthenticatedThumbnailOwner | undefined;
    if (!oldest) break;
    const oldUrl = authenticatedThumbRegistry.get(oldest);
    authenticatedThumbRegistry.delete(oldest);
    if (oldUrl) URL.revokeObjectURL(oldUrl);
    if (oldest.authenticatedThumbnailUrl === oldUrl) {
      delete oldest.authenticatedThumbnailUrl;
    }
  }
}

export async function loadAuthenticatedThumbnail(
  image: AuthenticatedThumbnailOwner,
  url: string,
  token: string,
  signal: AbortSignal,
) {
  if (image.authenticatedThumbnailUrl) {
    touchAuthenticatedThumbnail(image, image.authenticatedThumbnailUrl);
    return image.authenticatedThumbnailUrl;
  }
  if (signal.aborted) return;

  let job = authenticatedThumbJobs.get(image);
  if (job?.controller.signal.aborted) {
    authenticatedThumbJobs.delete(image);
    job = undefined;
  }
  if (!job) {
    const controller = new AbortController();
    job = {
      controller,
      subscribers: new Set(),
      settled: false,
      promise: Promise.resolve(undefined),
    };
    const currentJob = job;
    currentJob.promise = enqueueAuthenticatedThumbnail(async () => {
      const response = await fetch(url, {
        headers: { "x-admin-token": token },
        signal: controller.signal,
      });
      if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) return;

      const objectUrl = URL.createObjectURL(await response.blob());
      if (controller.signal.aborted) {
        URL.revokeObjectURL(objectUrl);
        return;
      }
      image.authenticatedThumbnailUrl = objectUrl;
      touchAuthenticatedThumbnail(image, objectUrl);
      return objectUrl;
    }, controller.signal).finally(() => {
      currentJob.settled = true;
      for (const subscriber of currentJob.subscribers) {
        subscriber.signal.removeEventListener("abort", subscriber.abort);
      }
      currentJob.subscribers.clear();
      if (authenticatedThumbJobs.get(image) === currentJob) authenticatedThumbJobs.delete(image);
    });
    authenticatedThumbJobs.set(image, currentJob);
  }

  return subscribeAuthenticatedThumbnail(job, signal);
}

function enqueueAuthenticatedThumbnail(run: () => Promise<string | undefined>, signal: AbortSignal) {
  return new Promise<string | undefined>((resolve, reject) => {
    authenticatedThumbQueue.push({ run, signal, resolve, reject });
    drainAuthenticatedThumbnailQueue();
  });
}

function drainAuthenticatedThumbnailQueue() {
  while (activeAuthenticatedThumbRequests < AUTH_THUMB_CONCURRENCY && authenticatedThumbQueue.length) {
    const task = authenticatedThumbQueue.shift();
    if (!task) return;
    if (task.signal.aborted) {
      task.resolve(undefined);
      continue;
    }
    activeAuthenticatedThumbRequests += 1;
    task.run().then(task.resolve, task.reject).finally(() => {
      activeAuthenticatedThumbRequests -= 1;
      drainAuthenticatedThumbnailQueue();
    });
  }
}

function subscribeAuthenticatedThumbnail(job: ThumbnailJob, signal: AbortSignal) {
  if (signal.aborted) return Promise.resolve(undefined);
  let subscriber: { signal: AbortSignal; abort: () => void };
  const aborted = new Promise<undefined>((resolve) => {
    subscriber = {
      signal,
      abort: () => {
        detachAuthenticatedThumbnailSubscriber(job, subscriber);
        resolve(undefined);
      },
    };
    job.subscribers.add(subscriber);
    signal.addEventListener("abort", subscriber.abort, { once: true });
  });
  return Promise.race([job.promise, aborted]).finally(() => {
    detachAuthenticatedThumbnailSubscriber(job, subscriber);
  });
}

function detachAuthenticatedThumbnailSubscriber(
  job: ThumbnailJob,
  subscriber: { signal: AbortSignal; abort: () => void },
) {
  subscriber.signal.removeEventListener("abort", subscriber.abort);
  job.subscribers.delete(subscriber);
  if (!job.settled && !job.subscribers.size) job.controller.abort();
}

export function reconcileAuthenticatedThumbnails<
  T extends AuthenticatedThumbnailOwner & { id: string; thumbnailUrl?: string },
>(previous: T[], next: T[]): void {
  const previousById = new Map<string, T>();
  for (const prev of previous) {
    if (prev.authenticatedThumbnailUrl && !previousById.has(prev.id)) {
      previousById.set(prev.id, prev);
    }
  }

  const claimed = new Set<T>();
  for (const item of next) {
    const prev = previousById.get(item.id);
    if (
      prev &&
      !claimed.has(prev) &&
      prev.authenticatedThumbnailUrl &&
      (prev.thumbnailUrl || "") === (item.thumbnailUrl || "")
    ) {
      const url = prev.authenticatedThumbnailUrl;
      item.authenticatedThumbnailUrl = url;
      authenticatedThumbRegistry.delete(prev);
      touchAuthenticatedThumbnail(item, url);
      if (prev !== item) delete prev.authenticatedThumbnailUrl;
      claimed.add(prev);
    }
  }

  const unclaimed = previous.filter((prev) => !claimed.has(prev));
  releaseAuthenticatedThumbnails(unclaimed);
}

export function releaseAuthenticatedThumbnails(images: AuthenticatedThumbnailOwner[]) {
  for (const image of images) {
    authenticatedThumbJobs.get(image)?.controller.abort();
    authenticatedThumbRegistry.delete(image);
    if (!image.authenticatedThumbnailUrl) continue;
    URL.revokeObjectURL(image.authenticatedThumbnailUrl);
    delete image.authenticatedThumbnailUrl;
  }
}

/** Test helper: clear LRU registry between cases. */
export function resetAuthenticatedThumbnailLru() {
  for (const job of authenticatedThumbJobs.values()) job.controller.abort();
  authenticatedThumbRegistry.clear();
}

/** Test helper: current tracked blob count. */
export function authenticatedThumbnailLruSize() {
  return authenticatedThumbRegistry.size;
}
