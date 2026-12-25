import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  AUTH_THUMB_CONCURRENCY,
  AUTH_THUMB_LIMIT,
  authenticatedThumbnailLruSize,
  canReuseGalleryList,
  createGalleryLoadGate,
  loadAuthenticatedThumbnail,
  mergeImagePage,
  reconcileAuthenticatedThumbnails,
  releaseAuthenticatedThumbnails,
  resetAuthenticatedThumbnailLru,
  shouldLoadMore,
} from "./gallery-loading.ts";

const originalFetch = globalThis.fetch;
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;

afterEach(() => {
  globalThis.fetch = originalFetch;
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
  resetAuthenticatedThumbnailLru();
});

test("gallery only loads another page while moving down and idle", () => {
  const ready = { isIntersecting: true, hasMore: true, loading: false, scrollingDown: true };

  assert.equal(shouldLoadMore(ready), true);
  assert.equal(shouldLoadMore({ ...ready, scrollingDown: false }), false);
  assert.equal(shouldLoadMore({ ...ready, loading: true }), false);
  assert.equal(shouldLoadMore({ ...ready, isIntersecting: false }), false);
});

test("gallery loads when downward scrolling starts after the sentinel was already intersecting", () => {
  const gate = createGalleryLoadGate();
  const idle = { hasMore: true, loading: false, scrollingDown: false };

  gate.updateIntersection(true);

  assert.equal(gate.shouldLoad(idle), false);
  assert.equal(gate.shouldLoad({ ...idle, scrollingDown: true }), true);
  gate.updateIntersection(false);
  assert.equal(gate.shouldLoad({ ...idle, scrollingDown: true }), false);
});

test("pagination appends the next page even while a search is active", () => {
  assert.deepEqual(mergeImagePage(["first"], ["second"], true), ["first", "second"]);
  assert.deepEqual(mergeImagePage(["first"], ["replacement"], false), ["replacement"]);
});

test("mergeImagePage keeps empty next pages and empty current lists", () => {
  assert.deepEqual(mergeImagePage([], ["only"], true), ["only"]);
  assert.deepEqual(mergeImagePage(["a"], [], true), ["a"]);
  assert.deepEqual(mergeImagePage(["a", "b"], [], false), []);
});

test("authenticated thumbnails survive masonry redraw without another request", async () => {
  let requests = 0;
  globalThis.fetch = async () => {
    requests += 1;
    return new Response(new Blob(["thumb"], { type: "image/jpeg" }), {
      headers: { "content-type": "image/jpeg" },
    });
  };
  URL.createObjectURL = () => "blob:authenticated-thumb";
  const image: { authenticatedThumbnailUrl?: string } = {};

  const first = await loadAuthenticatedThumbnail(image, "/api/thumb/1", "token", new AbortController().signal);
  const afterRedraw = await loadAuthenticatedThumbnail(image, "/api/thumb/1", "token", new AbortController().signal);

  assert.equal(first, "blob:authenticated-thumb");
  assert.equal(afterRedraw, first);
  assert.equal(requests, 1);
});

test("album state is reusable only for an exact non-stale request scope", () => {
  const root = { authenticated: true, collectionId: "", search: "" };

  assert.equal(canReuseGalleryList(root, { ...root }, false), true);
  assert.equal(canReuseGalleryList(root, { ...root, authenticated: false }, false), false);
  assert.equal(canReuseGalleryList(root, { ...root, collectionId: "collection-1" }, false), false);
  assert.equal(canReuseGalleryList(root, { ...root, search: "portrait" }, false), false);
  assert.equal(canReuseGalleryList(root, { ...root }, true), false);
  assert.equal(canReuseGalleryList(null, root, false), false);
});

test("simultaneous redraws share one authenticated thumbnail request", async () => {
  let requests = 0;
  let finish!: (response: Response) => void;
  globalThis.fetch = () => {
    requests += 1;
    return new Promise<Response>((resolve) => {
      finish = resolve;
    });
  };
  URL.createObjectURL = () => "blob:shared-thumb";
  const image: { authenticatedThumbnailUrl?: string } = {};

  const first = loadAuthenticatedThumbnail(image, "/api/thumb/1", "token", new AbortController().signal);
  const second = loadAuthenticatedThumbnail(image, "/api/thumb/1", "token", new AbortController().signal);
  assert.equal(requests, 1);
  finish(new Response(new Blob(["thumb"], { type: "image/jpeg" }), {
    headers: { "content-type": "image/jpeg" },
  }));

  assert.deepEqual(await Promise.all([first, second]), ["blob:shared-thumb", "blob:shared-thumb"]);
  assert.equal(requests, 1);
});

test("a redraw can retry immediately after the previous shared job aborts", async () => {
  let requests = 0;
  globalThis.fetch = async (_url, options) => {
    requests += 1;
    if (requests === 1) {
      await new Promise((_, reject) => {
        options?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      });
    }
    return new Response(new Blob(["thumb"], { type: "image/jpeg" }), {
      headers: { "content-type": "image/jpeg" },
    });
  };
  URL.createObjectURL = () => "blob:retried-thumb";
  const image: { authenticatedThumbnailUrl?: string } = {};
  const firstController = new AbortController();
  const first = loadAuthenticatedThumbnail(image, "/api/thumb/1", "token", firstController.signal);

  firstController.abort();
  assert.equal(await first, undefined);
  const second = await loadAuthenticatedThumbnail(image, "/api/thumb/1", "token", new AbortController().signal);

  assert.equal(second, "blob:retried-thumb");
  assert.equal(requests, 2);
});

test("authenticated thumbnail requests obey the global concurrency cap", async () => {
  const finishes: Array<(response: Response) => void> = [];
  let requests = 0;
  globalThis.fetch = () => {
    requests += 1;
    return new Promise<Response>((resolve) => finishes.push(resolve));
  };
  let objectUrl = 0;
  URL.createObjectURL = () => `blob:queued-${objectUrl++}`;
  const images = Array.from({ length: AUTH_THUMB_CONCURRENCY + 2 }, () => ({}));
  const loads = images.map((image) =>
    loadAuthenticatedThumbnail(image, "/api/thumb/x", "token", new AbortController().signal));

  assert.equal(requests, AUTH_THUMB_CONCURRENCY);
  const initial = finishes.slice();
  for (const finish of initial) {
    finish(new Response(new Blob(["thumb"], { type: "image/jpeg" }), {
      headers: { "content-type": "image/jpeg" },
    }));
  }
  await Promise.all(loads.slice(0, AUTH_THUMB_CONCURRENCY));
  assert.equal(requests, AUTH_THUMB_CONCURRENCY + 2);
  for (const finish of finishes.slice(AUTH_THUMB_CONCURRENCY)) {
    finish(new Response(new Blob(["thumb"], { type: "image/jpeg" }), {
      headers: { "content-type": "image/jpeg" },
    }));
  }
  await Promise.all(loads);
});

test("an aborted queued thumbnail never starts a network request", async () => {
  const finishes: Array<(response: Response) => void> = [];
  let requests = 0;
  globalThis.fetch = () => {
    requests += 1;
    return new Promise<Response>((resolve) => finishes.push(resolve));
  };
  URL.createObjectURL = () => "blob:queue-thumb";
  const activeLoads = Array.from({ length: AUTH_THUMB_CONCURRENCY }, () =>
    loadAuthenticatedThumbnail({}, "/api/thumb/x", "token", new AbortController().signal));
  const queuedController = new AbortController();
  const queued = loadAuthenticatedThumbnail({}, "/api/thumb/queued", "token", queuedController.signal);

  queuedController.abort();
  assert.equal(await queued, undefined);
  finishes[0](new Response(new Blob(["thumb"], { type: "image/jpeg" }), {
    headers: { "content-type": "image/jpeg" },
  }));
  await activeLoads[0];
  assert.equal(requests, AUTH_THUMB_CONCURRENCY);

  for (const finish of finishes.slice(1)) {
    finish(new Response(new Blob(["thumb"], { type: "image/jpeg" }), {
      headers: { "content-type": "image/jpeg" },
    }));
  }
  await Promise.all(activeLoads);
});

test("authenticated thumbnail URLs are revoked at the list boundary", () => {
  const revoked: string[] = [];
  URL.revokeObjectURL = (url) => revoked.push(url);
  const images = [
    { authenticatedThumbnailUrl: "blob:first" },
    { authenticatedThumbnailUrl: "blob:second" },
    {},
  ];

  releaseAuthenticatedThumbnails(images);

  assert.deepEqual(revoked, ["blob:first", "blob:second"]);
  assert.deepEqual(images, [{}, {}, {}]);
});

test("authenticated thumbnail LRU evicts the oldest entry beyond the limit", async () => {
  const revoked: string[] = [];
  let counter = 0;
  globalThis.fetch = async () =>
    new Response(new Blob(["thumb"], { type: "image/jpeg" }), {
      headers: { "content-type": "image/jpeg" },
    });
  URL.createObjectURL = () => `blob:thumb-${counter++}`;
  URL.revokeObjectURL = (url) => revoked.push(url);

  const images = Array.from({ length: AUTH_THUMB_LIMIT + 2 }, () => ({} as { authenticatedThumbnailUrl?: string }));
  for (const image of images) {
    await loadAuthenticatedThumbnail(image, "/api/thumb/x", "token", new AbortController().signal);
  }

  assert.equal(authenticatedThumbnailLruSize(), AUTH_THUMB_LIMIT);
  assert.equal(revoked.length, 2);
  assert.equal(images[0].authenticatedThumbnailUrl, undefined);
  assert.equal(images[1].authenticatedThumbnailUrl, undefined);
  assert.ok(images[2].authenticatedThumbnailUrl);
  assert.ok(images[images.length - 1].authenticatedThumbnailUrl);
});

test("touching a cached thumbnail keeps it from being the next LRU eviction", async () => {
  const revoked: string[] = [];
  let counter = 0;
  globalThis.fetch = async () =>
    new Response(new Blob(["thumb"], { type: "image/jpeg" }), {
      headers: { "content-type": "image/jpeg" },
    });
  URL.createObjectURL = () => `blob:thumb-${counter++}`;
  URL.revokeObjectURL = (url) => revoked.push(url);

  const images = Array.from({ length: AUTH_THUMB_LIMIT }, () => ({} as { authenticatedThumbnailUrl?: string }));
  for (const image of images) {
    await loadAuthenticatedThumbnail(image, "/api/thumb/x", "token", new AbortController().signal);
  }

  // Touch the oldest entry so the second-oldest is evicted next.
  await loadAuthenticatedThumbnail(images[0], "/api/thumb/x", "token", new AbortController().signal);

  const extra: { authenticatedThumbnailUrl?: string } = {};
  await loadAuthenticatedThumbnail(extra, "/api/thumb/x", "token", new AbortController().signal);

  assert.equal(authenticatedThumbnailLruSize(), AUTH_THUMB_LIMIT);
  assert.equal(revoked.length, 1);
  assert.ok(images[0].authenticatedThumbnailUrl);
  assert.equal(images[1].authenticatedThumbnailUrl, undefined);
});

test("reconcileAuthenticatedThumbnails keeps matching blob URLs and transfers LRU ownership", async () => {
  const revoked: string[] = [];
  let counter = 0;
  globalThis.fetch = async () =>
    new Response(new Blob(["thumb"], { type: "image/jpeg" }), {
      headers: { "content-type": "image/jpeg" },
    });
  URL.createObjectURL = () => `blob:reconciled-${counter++}`;
  URL.revokeObjectURL = (url) => revoked.push(url);

  const prevKept: { id: string; thumbnailUrl?: string; authenticatedThumbnailUrl?: string } = {
    id: "keep",
    thumbnailUrl: "/api/thumb/keep?v=1",
  };
  const prevRemoved: { id: string; thumbnailUrl?: string; authenticatedThumbnailUrl?: string } = {
    id: "remove",
    thumbnailUrl: "/api/thumb/remove?v=1",
  };
  await loadAuthenticatedThumbnail(prevKept, "/api/thumb/keep?v=1", "token", new AbortController().signal);
  await loadAuthenticatedThumbnail(prevRemoved, "/api/thumb/remove?v=1", "token", new AbortController().signal);
  const keptUrl = prevKept.authenticatedThumbnailUrl;
  const removedUrl = prevRemoved.authenticatedThumbnailUrl;

  const nextKept: { id: string; thumbnailUrl?: string; authenticatedThumbnailUrl?: string } = {
    id: "keep",
    thumbnailUrl: "/api/thumb/keep?v=1",
  };
  const nextAdded: { id: string; thumbnailUrl?: string; authenticatedThumbnailUrl?: string } = {
    id: "add",
    thumbnailUrl: "/api/thumb/add?v=1",
  };

  reconcileAuthenticatedThumbnails([prevKept, prevRemoved], [nextKept, nextAdded]);

  assert.equal(nextKept.authenticatedThumbnailUrl, keptUrl);
  assert.equal(prevKept.authenticatedThumbnailUrl, undefined);
  assert.equal(prevRemoved.authenticatedThumbnailUrl, undefined);
  assert.equal(nextAdded.authenticatedThumbnailUrl, undefined);
  assert.deepEqual(revoked, [removedUrl]);
  assert.equal(authenticatedThumbnailLruSize(), 1);

  releaseAuthenticatedThumbnails([nextKept]);
  assert.deepEqual(revoked, [removedUrl, keptUrl]);
  assert.equal(nextKept.authenticatedThumbnailUrl, undefined);
  assert.equal(authenticatedThumbnailLruSize(), 0);
});

test("reconcileAuthenticatedThumbnails evicts transferred entries through the new object reference", async () => {
  const revoked: string[] = [];
  let counter = 0;
  globalThis.fetch = async () =>
    new Response(new Blob(["thumb"], { type: "image/jpeg" }), {
      headers: { "content-type": "image/jpeg" },
    });
  URL.createObjectURL = () => `blob:lru-${counter++}`;
  URL.revokeObjectURL = (url) => revoked.push(url);

  const prev = Array.from({ length: AUTH_THUMB_LIMIT }, (_, index) => ({
    id: `img-${index}`,
    thumbnailUrl: `/api/thumb/${index}?v=1`,
  } as { id: string; thumbnailUrl?: string; authenticatedThumbnailUrl?: string }));
  for (const image of prev) {
    await loadAuthenticatedThumbnail(image, image.thumbnailUrl!, "token", new AbortController().signal);
  }
  const firstUrl = prev[0].authenticatedThumbnailUrl;

  const next = prev.map((image) => ({
    id: image.id,
    thumbnailUrl: image.thumbnailUrl,
  } as { id: string; thumbnailUrl?: string; authenticatedThumbnailUrl?: string }));
  reconcileAuthenticatedThumbnails(prev, next);

  assert.equal(authenticatedThumbnailLruSize(), AUTH_THUMB_LIMIT);
  assert.deepEqual(revoked, []);

  const extra: { id: string; thumbnailUrl?: string; authenticatedThumbnailUrl?: string } = {
    id: "extra",
    thumbnailUrl: "/api/thumb/extra?v=1",
  };
  await loadAuthenticatedThumbnail(extra, extra.thumbnailUrl!, "token", new AbortController().signal);

  assert.equal(authenticatedThumbnailLruSize(), AUTH_THUMB_LIMIT);
  assert.deepEqual(revoked, [firstUrl]);
  assert.equal(next[0].authenticatedThumbnailUrl, undefined);
  assert.ok(next[1].authenticatedThumbnailUrl);
});

test("reconcileAuthenticatedThumbnails revokes stale blob when thumbnailUrl version changes", async () => {
  const revoked: string[] = [];
  globalThis.fetch = async () =>
    new Response(new Blob(["thumb"], { type: "image/jpeg" }), {
      headers: { "content-type": "image/jpeg" },
    });
  URL.createObjectURL = () => "blob:old-version";
  URL.revokeObjectURL = (url) => revoked.push(url);

  const prev: { id: string; thumbnailUrl?: string; authenticatedThumbnailUrl?: string } = {
    id: "same-id",
    thumbnailUrl: "/api/thumb/same-id?v=1",
  };
  await loadAuthenticatedThumbnail(prev, prev.thumbnailUrl!, "token", new AbortController().signal);

  const next: { id: string; thumbnailUrl?: string; authenticatedThumbnailUrl?: string } = {
    id: "same-id",
    thumbnailUrl: "/api/thumb/same-id?v=2",
  };
  reconcileAuthenticatedThumbnails([prev], [next]);

  assert.equal(next.authenticatedThumbnailUrl, undefined);
  assert.equal(prev.authenticatedThumbnailUrl, undefined);
  assert.deepEqual(revoked, ["blob:old-version"]);
  assert.equal(authenticatedThumbnailLruSize(), 0);
});
