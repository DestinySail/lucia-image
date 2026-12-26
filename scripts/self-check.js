import { existsSync, readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

const index = read("../index.html");
const store = read("../src/stores/images.ts");
const gallery = read("../src/views/GalleryView.vue");
const adminView = read("../src/views/AdminView.vue");
const router = read("../src/router.ts");
const grid = read("../src/components/GalleryGrid.vue");
const media = read("../src/components/ImageMedia.vue");
const galleryLoading = read("../src/utils/gallery-loading.ts");
const admin = read("../src/components/AdminPanel.vue");
const galleryManager = read("../src/components/GalleryManager.vue");
const login = read("../src/components/AdminLogin.vue");
const css = read("../src/assets/main.css");
const photoSwipe = read("../src/composables/usePhotoSwipe.ts");
const vite = read("../vite.config.ts");
const cloudflareConfig = read("../cloudflare.config.ts");
const imagesApi = read("../functions/api/images/index.js");
const imageApi = read("../functions/api/images/[id].js");
const rawApi = read("../functions/api/raw/[id].js");
const thumbApi = read("../functions/api/thumb/[id].js");
const tagUtils = read("../functions/_shared/tags.js");
const tagsBackfillApi = read("../functions/api/tags/backfill.js");
const authApi = read("../functions/_shared/auth.js");
const authEndpoint = read("../functions/api/auth.js");
const accessApi = read("../functions/_shared/access.js");
const imageProjection = read("../functions/_shared/image-projection.js");
const rebuildIndexScript = read("./rebuild-r2-index.mjs");
const collectionsApi = read("../functions/api/collections.js");
const files = [index, store, gallery, adminView, router, grid, media, admin, login, css, vite].join("\n");

for (const text of ["Lucia Image", "复制站点链接", "上传", "返回首页", "Ctrl + V", "管理登录"]) {
  assert(files.includes(text), `missing UI text: ${text}`);
}

assert(router.includes("createRouter"), "Vue Router should be configured");
assert(router.includes("/admin"), "admin route should exist");
assert(gallery.includes("<WelcomeView v-else-if=\"showLanding\""), "home should keep the landing page before entering the public gallery");
assert(gallery.includes('v-if="store.isAuthenticated"') && gallery.includes("<GalleryManager"), "management tools should only render for admins");
assert(gallery.includes("goUpload"), "home should own upload entry logic");
assert(!gallery.includes("loginAndUpload"), "upload should not own a second login flow");
assert(gallery.includes("IntersectionObserver"), "gallery should lazy-render more images while scrolling");
assert(gallery.includes("store.hasMoreImages"), "gallery should paginate images from the server instead of loading all at once");
assert(gallery.includes("load-more-sentinel"), "gallery should expose a scroll sentinel for loading more");
assert(gallery.includes("没有相关标签的图片"), "gallery search should show an empty state when no results");
assert(grid.includes(':scroll-container="scrollContainer"') && grid.includes("layoutComplete"), "masonry should restore the gallery scroll container and report redraw completion");
assert(gallery.includes("scrollingDown") && gallery.includes("loadingMore") && !gallery.includes("requestAnimationFrame"), "load-more should guard direction and layout completion without a racing RAF correction");
assert(gallery.includes("[hasMoreImages, loadMoreTrigger, galleryBody]") && gallery.includes('{ flush: "post" }'), "load-more observer should install after the sentinel and scroll root exist");
assert(galleryLoading.includes("createGalleryLoadGate") && galleryLoading.includes("loadAuthenticatedThumbnail"), "gallery loading policies should stay independently testable");
assert(galleryLoading.includes("AUTH_THUMB_LIMIT") && galleryLoading.includes("40"), "authenticated thumbnail object URLs should have a fixed LRU upper bound");
assert(media.includes("onImageError") && media.includes("armProtectedObserver"), "protected ImageMedia should re-arm intersection loading after revoked blob errors");
assert(gallery.includes("loadMoreGate.updateIntersection") && gallery.match(/function onScroll\(\)[\s\S]*maybeLoadMore\(\)/), "downward scrolling should recheck a sentinel that was already intersecting");
assert(gallery.match(/function onGalleryLayoutComplete\(\)[\s\S]*scrollingDown\.value = false[\s\S]*lastScrollTop =/), "layout completion should consume programmatic masonry scroll restoration");
assert(gallery.includes("ConfirmActionDialog"), "home deletion should use the shadcn confirmation dialog");
assert(!gallery.includes("confirm(") && !galleryManager.includes("confirm(") && !galleryManager.includes("prompt("), "gallery management should not use native dialogs");
assert(gallery.includes("store.deleteImage"), "home deletion should reuse the store delete action");
assert(gallery.includes("usePhotoSwipeGallery"), "gallery should use PhotoSwipe for fullscreen viewing");
assert(gallery.includes("handleGalleryChange") && gallery.match(/fetch\(image\.rawUrl[\s\S]*"x-admin-token"[\s\S]*\.decode\(\)[\s\S]*gallery\.replaceCurrentSource\(image\.id, objectUrl\)/), "the active private PhotoSwipe slide should fetch, decode, and replace exactly one authenticated original");
assert(grid.includes("MasonryWall"), "gallery should use the Vue masonry library");
assert(grid.includes("canDelete?: boolean"), "gallery should only show delete actions when the user is authenticated");
assert(grid.includes("deleteImage: [image: ImageItem]"), "gallery should emit image deletion requests upward");
assert(grid.includes("selectTag: [tag: string]"), "gallery should emit tag filter requests upward");
assert(grid.includes("tile-delete"), "gallery should render a hover delete button");
assert(grid.includes("tile-tags"), "gallery cards should show image tags");
assert(grid.includes("toggleSelection"), "gallery cards should support admin selection");
assert(grid.includes("toggleHidden") && grid.includes("EyeIcon") && grid.includes("EyeOffIcon"), "gallery cards should restore the independent hidden toggle");
assert(galleryManager.includes("updateImagesSequential"), "gallery manager should batch metadata updates sequentially");
assert(store.match(/async updateImageMetadata[\s\S]*try \{[\s\S]*await fetch[\s\S]*catch \{[\s\S]*网络异常，图片更新失败。[\s\S]*return false/) && store.match(/async updateImagesSequential[\s\S]*for \(const \[index, update\][\s\S]*await this\.updateImageMetadata[\s\S]*failed\.push/), "network failures should become per-image failures without stopping sequential updates");
assert(galleryManager.includes("cancelManaging") && galleryManager.includes("保存中..."), "batch management should support cancel and pending save states");
assert(galleryManager.includes("CollectionDialog") && galleryManager.includes("ConfirmActionDialog"), "collection workflows should use shadcn dialogs");
assert(galleryManager.includes("exactCollectionIds"), "gallery manager should edit flat collection membership");
assert(galleryManager.includes("createCollectionAddPlan") && galleryManager.includes("已加入") && galleryManager.includes("添加到合集"), "collection additions should expose existing membership and submit only a differential plan");
assert(galleryManager.includes("setCollectionAddDialogOpen") && galleryManager.includes('aria-live="polite"'), "collection additions should stay visible and announce sequential progress while pending");
assert(grid.includes("collectionNamesByImageId") && grid.includes("tile-collections"), "management cards should show their existing collection membership");
assert(grid.includes(':aria-pressed="selectedIds?.includes(image.id)"') && grid.includes(':tabindex="managing ? -1 : undefined"'), "management cards should expose one keyboard selection control with pressed state");
assert(galleryManager.includes("rotateShareLink") && galleryManager.includes("copyShareLink") && galleryManager.includes("revokeShareLink"), "gallery manager should manage revocable share links");
assert(gallery.includes("shareTokenFromRoute") && gallery.includes("?share=${encodeURIComponent"), "route-driven image loads should preserve share tokens");
assert(gallery.match(/async function initGalleryForSelected[\s\S]*await loadSingleImage\(id\);[\s\S]*await nextTick\(\);[\s\S]*gallery\.init\(\);/), "route-driven images should load before PhotoSwipe initializes");
assert(grid.includes("return 5"), "gallery should support up to five columns");
assert(grid.includes("return 2"), "mobile gallery should render two columns");
assert(grid.includes("data-pswp-width"), "PhotoSwipe should read dimensions from gallery links");
assert(grid.includes("data-page-url"), "PhotoSwipe toolbar should know the share page URL");
assert(grid.includes("data-raw-url"), "PhotoSwipe toolbar should know the original image URL");
assert(grid.includes("data-download-name"), "PhotoSwipe should keep the image filename for downloads");
assert(grid.includes("data-image-id"), "PhotoSwipe should be able to open images by stable id");
assert(grid.includes("usesPhotoSwipe(image)") && grid.includes("canOpenDirectly(image)") && grid.includes("event.stopPropagation()"), "protected images should enter the shared PhotoSwipe sequence through the authenticated callback path");
assert(grid.match(/if \(!canOpenDirectly\(image\)\)[\s\S]*emit\("selectImage", image\.id\)/), "protected images should request authenticated PhotoSwipe opening");
assert(grid.includes("tile-overlay"), "gallery cards should show a Pinry-style hover overlay");
assert(grid.includes("tile-name"), "gallery cards should show image name in overlay");
assert(photoSwipe.includes("orderedLinks"), "PhotoSwipe should use visual order instead of masonry DOM order");
assert(photoSwipe.includes("getBoundingClientRect"), "PhotoSwipe visual order should be based on rendered card position");
assert(photoSwipe.includes("clickedIndex"), "PhotoSwipe clicks should map to visual order");
assert(photoSwipe.includes("openById"), "route-driven opening should use visual order by image id");
assert(photoSwipe.match(/on\("change"[\s\S]*isProtected\(link\)\) resetProtectedSource\(link\)[\s\S]*onChange/) && photoSwipe.includes("replaceCurrentSource"), "PhotoSwipe should reset a protected slide only when it becomes active, then replace its source in place");
assert(!photoSwipe.match(/on\("close"[\s\S]{0,160}resetProtectedSource/), "PhotoSwipe should keep the decoded original visible through the close animation");
assert(photoSwipe.includes("content.element") && !photoSwipe.includes("refreshSlideContent(0)"), "protected originals should update the current image in place without rebuilding the PhotoSwipe slide");
assert(photoSwipe.includes('children: "a[data-pswp-width]"') && photoSwipe.includes("preload: [0, 1]"), "PhotoSwipe should keep every visible card in order, preload only the next slide, and keep protected neighbors on thumbnails/placeholders");
assert(photoSwipe.match(/function orderedLinks\(\)[\s\S]*filter\(\(link\) => link\.dataset\.pswpWidth\)/) && !photoSwipe.match(/function orderedLinks\(\)[\s\S]*filter\(\(link\) => link\.dataset\.shareable/), "mixed public and protected images should share one visual navigation sequence");
assert(photoSwipe.includes("protectedThumbnailSource") && photoSwipe.includes('src.startsWith("blob:")'), "protected neighbors should expose only authorized thumbnails or a safe placeholder");
assert(photoSwipe.includes("uiRegister"), "PhotoSwipe toolbar actions should be registered with the v5 UI API");
assert(photoSwipe.includes('toast("已复制原图链接")'), "PhotoSwipe share button should copy raw URL and show a toast");
assert(photoSwipe.includes("复制原图链接"), "PhotoSwipe should restore copy original link action");
assert(photoSwipe.includes("下载原图"), "PhotoSwipe should restore original image download action");
assert(photoSwipe.includes("useClipboard({ legacy: true })") && !photoSwipe.includes("navigator.clipboard"), "PhotoSwipe copy actions should fall back when the Clipboard API is unavailable");
assert(gallery.match(/<header class="galaxy-header">[\s\S]*<GalleryManager[\s\S]*<\/header>[\s\S]*<div ref="galleryBody" class="gallery-body"/), "collection management should stay above the dedicated scrolling image list");
assert(adminView.includes("backHome"), "admin page should expose back navigation");
assert(!adminView.includes("await store.loadImages()"), "returning home should not duplicate the gallery list request");
assert(adminView.includes("返回首页"), "admin page should expose a home button");
assert(admin.includes("uploadProgressItems"), "batch uploads should display per-file progress");
assert(admin.includes("cfbed-progress-bar"), "upload progress should render custom progress bars");
assert(login.includes("@/components/ui/button"), "login should use shadcn button");
assert(login.includes("@/components/ui/input"), "login should use shadcn input");
assert(store.includes("UploadProgressItem"), "store should model per-file upload progress");
assert(store.includes("!image.tags?.length"), "store should check for missing tags to backfill");
assert(store.includes("backfillMissingTags"), "store should support backfilling tags for old images");
assert(store.includes("/api/tags/backfill"), "store should call the admin tag backfill route");
assert(store.includes("status: \"pending\""), "uploads should start each item as pending");
assert(store.includes("progressItem.status = \"done\""), "uploads should mark finished files");
assert(store.includes("setTimeout"), "finished upload rows should disappear after completion");
assert(!store.includes("localStorage"), "admin password must not persist in browser storage");
assert(!store.includes("adminPassword"), "raw admin passwords should be exchanged for short-lived tokens");
assert(store.includes("sessionStorage") && store.includes("lucia_admin_token"), "admin tokens should live only in tab-scoped session storage");
assert(store.includes("UPLOAD_BATCH_SIZE = 3") && store.includes("uploadImageBatch"), "multi-file uploads should use bounded three-item batches");
const readme = read("../README.md");
const claudeMd = read("../CLAUDE.md");
assert(readme.includes("sessionStorage") && !readme.includes("令牌只保存在当前页面内存中"), "README should document sessionStorage token storage");
assert(claudeMd.includes("sessionStorage") && claudeMd.includes("lucia_admin_token"), "CLAUDE should document sessionStorage token storage");
assert(!claudeMd.includes("空时前端展示内置 demo") && !claudeMd.includes("未登录时显示 demo 图片"), "CLAUDE should not claim empty-list demo images");
assert(readme.includes("ADMIN_TOKEN_VERSION") && claudeMd.includes("ADMIN_TOKEN_VERSION"), "docs should explain optional token version revocation");
assert(store.includes('"x-admin-token"'), "protected browser requests should use the signed admin token");
assert(store.includes("MAX_IMAGE_BYTES"), "browser uploads should reject oversized images before processing");
assert(store.includes("response.body.getReader()"), "remote uploads should stop reading after the byte limit");
assert(store.includes("skippedUploadSummary"), "mixed uploads should report rejected files");
assert(store.includes("XMLHttpRequest"), "upload progress should use XMLHttpRequest");
assert(media.includes("thumbnailUrl || props.image.rawUrl"), "gallery media should prefer thumbnails");
assert(media.includes("aspectRatio"), "real images should reserve aspect ratio before lazy thumbnails load");
assert(media.includes(":width=\"imageWidth\""), "real images should expose dimensions to stabilize masonry");
assert(media.includes('v-if="!resolvedSrc"') && media.includes("IntersectionObserver") && media.includes("!token || !canLoad"), "protected media should keep a stable placeholder and wait for visibility before fetching authenticated bytes");
assert(media.includes("loadAuthenticatedThumbnail") && store.includes("releaseAuthenticatedThumbnails"), "authenticated thumbnails should survive masonry redraw and release at list boundaries");
assert(vite.includes("@tailwindcss/vite"), "shadcn-vue styles should be wired through Tailwind");
assert(vite.includes("alias"), "shadcn-vue imports should have an alias");
assert(cloudflareConfig.includes('entrypoint: "./functions/worker.js"'), "Workers config should point to functions/worker.js");
assert(
  cloudflareConfig.includes('notFoundHandling: "single-page-application"') && cloudflareConfig.includes("runWorkerFirst"),
  "Workers assets config should enable SPA fallback and runWorkerFirst",
);
assert(!cloudflareConfig.includes("rateLimit("), "Workers config should not declare rateLimit bindings");
assert(authApi.includes("auth-rate/"), "admin login attempts should be shared through R2");
assert(css.includes("@import \"shadcn-vue/tailwind.css\""), "shadcn-vue Tailwind styles should be imported");
assert(css.includes("--app-bg: #151419"), "mobile UI should switch to a dark two-column feed style");
assert(css.includes(".tile-shell:hover .tile-overlay"), "desktop hover should reveal overlay with actions");
assert(css.includes(".tile:hover .tile-media"), "hovering gallery cards should animate thumbnail zoom");
assert(css.includes(".load-more-sentinel"), "scroll loading sentinel should be styled");
const landingZ = css.match(/\.landing\s*\{[^}]*z-index:\s*(\d+)/s);
assert(landingZ && parseInt(landingZ[1]) < 50, "landing z-index must stay below teleported dialog z-50 so login dialog is visible");
// FE-1: 覆盖层隐藏时（opacity:0）子按钮不能可命中，否则触屏与键盘会误触看不见的"删除"。
// pointer-events 是继承属性：.tile-overlay 为 none 时子元素必须跟着 none，只有揭示态才交还 auto。
assert(
  !/\.tile-hide\s*,\s*\.tile-delete\s*\{[^}]*pointer-events:\s*auto/.test(css),
  "hidden overlay actions must stay unclickable; pointer-events:auto belongs to the hover/focus reveal rules only",
);
assert(
  css.includes(".tile-shell:hover .tile-hide") && css.includes(".tile-shell:focus-within .tile-hide"),
  "overlay actions should become clickable only after hover or keyboard focus reveals the overlay",
);
assert(
  css.includes(".tile-shell:focus-within .tile-overlay"),
  "keyboard focus inside a card must reveal the overlay before its actions are reachable",
);
assert(css.includes("@media (hover: none)"), "touch devices have no hover, so the overlay must stay visible there instead of being invisibly clickable");
assert(css.includes(".gallery-body::-webkit-scrollbar-thumb") && css.includes("scrollbar-color:"), "gallery should use a themed native scrollbar in Chromium and Firefox");
assert(/\.tile-overlay\s*\{\s*padding:/.test(css), "mobile overlay should adapt spacing");
assert(css.includes(".pswp__button--copy-share"), "PhotoSwipe should style restored share/copy/download actions");
assert(imagesApi.includes("uploadedAt: new Date().toISOString()"), "uploads should store upload time");
assert(imagesApi.includes("generateTags") && imagesApi.includes("waitUntil") && imagesApi.includes("fillTagsInBackground"), "uploads should generate tags asynchronously after responding");
assert(imagesApi.includes("tags: []"), "upload response path should start with empty tags before background AI");
assert(imagesApi.includes("upsertIndexItem") || imagesApi.includes("rebuildIndex"), "list index must be rebuilt/upserted, not fire-and-forget");
const metaIndex = read("../functions/_shared/meta-index.js");
assert(metaIndex.includes("await writeIndex"), "index rebuild must await R2 write so meta/_index.json persists");
assert(metaIndex.includes("listMetaKeys") || metaIndex.includes("list({"), "index rebuild should list meta keys");
assert(metaIndex.includes("patchIndexItem"), "index should support incremental item patches");
const cacheHelper = read("../functions/_shared/cache.js");
assert(cacheHelper.includes("purgeImageCaches") && cacheHelper.includes("thumbnailCacheVersion"), "cache purge helper should cover raw/thumb version URLs");
assert(imageApi.includes("purgeImageCaches") && collectionsApi.includes("purgeImageCaches"), "visibility downgrade and delete paths should purge edge caches");
assert(tagsBackfillApi.includes("patchIndexItem") && !tagsBackfillApi.includes("if (updated) {\n    await env.IMAGE_BUCKET.delete(INDEX_KEY)"), "backfill should prefer incremental index patches over unconditional rebuild");
assert(authApi.includes("ADMIN_TOKEN_VERSION") && authApi.includes("tokenPayload"), "admin tokens should support optional versioned HMAC payloads");
assert(tagUtils.includes("@cf/meta/llama-3.2-11b-vision-instruct"), "tag generation should use a Cloudflare Workers AI vision model");
assert(tagUtils.includes('prompt: "agree"'), "tag generation should handle the model license handshake");
assert(imageProjection.includes("tags: Array.isArray(meta.tags) ? meta.tags : []"), "shared image projection should return safe tag arrays");
assert(imageProjection.includes("collectionIds: Array.isArray(meta.collectionIds)") && imageProjection.includes('filter((id) => typeof id === "string")'), "shared image projection should return safe collection ids");
assert(imageProjection.includes("hidden: meta.hidden === true") && imagesApi.includes("projectImage") && imageApi.includes("projectImage"), "list and single-image APIs should share hidden-field normalization");
assert(rebuildIndexScript.includes('import { projectImage }') && rebuildIndexScript.includes("projectImage(meta)"), "the maintenance rebuild should use the runtime image projection");
assert(imageApi.includes('if ("hidden" in body)') && store.includes("hidden?: boolean"), "hidden metadata should round-trip through the shared image update path");
assert(collectionsApi.includes('const KEY = "collections/_index.json"'), "collections should use one small R2 index");
assert(tagUtils.includes("arrayBufferToBase64"), "tag generation should pass image bytes to Workers AI");
assert(tagsBackfillApi.includes("onRequestPost"), "old images should have an admin-only backfill route");
assert(tagsBackfillApi.includes("meta.thumbnailKey || meta.imageKey"), "backfill should tag thumbnails before originals");
assert(tagsBackfillApi.includes("listMetaKeys"), "backfill should skip the aggregate index and paginate meta keys");
assert(tagsBackfillApi.includes("Number(body.limit) || 5"), "backfill should run in small batches");
assert(store.includes("JSON.stringify({ limit: 5, cursor })"), "store should continue tag backfill from the server cursor");
assert(store.includes("网络中断后暂停"), "store should handle backfill network failures");
const { projectImage: projectLegacyImage } = await import("../functions/_shared/image-projection.js");
const projectedLegacy = projectLegacyImage({ id: "legacy", tags: [], visibility: "public" });
assert(
  projectedLegacy.uploadedAt === "" && projectedLegacy.name === "",
  "legacy metadata without name/uploadedAt must project string defaults, otherwise the rebuilt index never validates and every list request rebuilds",
);
assert(imagesApi.includes("thumbnailKey"), "metadata should keep a thumbnail object key");
assert(imagesApi.includes('"cache-control": "no-store"'), "image metadata should not be served stale after mutations");
assert(imagesApi.includes("SUPPORTED_IMAGE_TYPES"), "uploads should allow only safe raster image types");
assert(imagesApi.includes("MAX_THUMBNAIL_BYTES"), "AI thumbnails should have a strict size limit");
assert(authApi.includes('crypto.subtle.digest("SHA-256"'), "admin password checks should use fixed-length hashes");
assert(!authApi.includes("cookie") && !authEndpoint.includes("set-cookie"), "admin authentication must not use persistent cookies");
assert(accessApi.includes('return VISIBILITIES.has(meta?.visibility) ? meta.visibility : "private"'), "missing visibility should default to private");
assert(imageProjection.includes("thumbnailUrl") && imageApi.includes("projectImage"), "single image API should return the shared thumbnail URL");
assert(rawApi.includes("caches.default"), "raw images should be cached at Cloudflare edge");
assert(thumbApi.includes("caches.default"), "thumbnails should be cached at Cloudflare edge");
const workerEntryUrl = new URL("../functions/worker.js", import.meta.url);
assert(existsSync(workerEntryUrl), "Worker entrypoint functions/worker.js should exist");
assert(
  read("../functions/worker.js").includes("env.ASSETS.fetch(request)"),
  "Worker entrypoint should delegate static assets to env.ASSETS.fetch(request)",
);

const { authenticateAdmin, createAdminToken, isAdmin } = await import("../functions/_shared/auth.js");
const adminRequest = new Request("https://example.com/api/auth", {
  headers: { "x-admin-password": "correct horse battery staple", "cf-connecting-ip": "192.0.2.1" },
});
const authRateKeys = new Set();
const authRateBucket = {
  put: async (key) => authRateKeys.add(key),
  list: async ({ prefix }) => ({ objects: [...authRateKeys].filter((key) => key.startsWith(prefix)).map((key) => ({ key })) }),
  delete: async (key) => authRateKeys.delete(key),
};
assert((await authenticateAdmin(adminRequest, { ADMIN_PASSWORD: "correct horse battery staple", IMAGE_BUCKET: authRateBucket })).ok, "valid admin password should pass");
assert(!(await authenticateAdmin(adminRequest, { ADMIN_PASSWORD: "wrong", IMAGE_BUCKET: authRateBucket })).ok, "invalid admin password should fail");
assert(
  (await authenticateAdmin(adminRequest, { ADMIN_PASSWORD: "correct horse battery staple" })).reason === "unavailable",
  "a missing rate-limit store must report unavailable, not rate-limited (429 would mislead clients)",
);
const adminToken = await createAdminToken({ ADMIN_PASSWORD: "secret" });
const tokenHeaders = { "x-admin-token": adminToken };
assert(await isAdmin(new Request("https://example.com/api/images", { headers: tokenHeaders }), { ADMIN_PASSWORD: "secret" }), "signed admin tokens should pass");
assert(!(await isAdmin(new Request("https://example.com/api/images", { headers: { "x-admin-token": `${adminToken}x` } }), { ADMIN_PASSWORD: "secret" })), "tampered admin tokens should fail");
assert(!(await isAdmin(new Request("https://example.com/api/images", { headers: { cookie: `lucia_admin=${adminToken}` } }), { ADMIN_PASSWORD: "secret" })), "admin cookies should not authenticate requests");
const versionedEnv = { ADMIN_PASSWORD: "secret", ADMIN_TOKEN_VERSION: "rotate-1" };
assert(!(await isAdmin(new Request("https://example.com/api/images", { headers: tokenHeaders }), versionedEnv)), "setting ADMIN_TOKEN_VERSION should invalidate previously signed tokens");
const versionedToken = await createAdminToken(versionedEnv);
assert(await isAdmin(new Request("https://example.com/api/images", { headers: { "x-admin-token": versionedToken } }), versionedEnv), "tokens signed with the current ADMIN_TOKEN_VERSION should pass");

const sessionKeys = new Set();
const sessionEnv = {
  ADMIN_PASSWORD: "secret",
  IMAGE_BUCKET: {
    put: async (key) => sessionKeys.add(key),
    list: async ({ prefix }) => ({ objects: [...sessionKeys].filter((key) => key.startsWith(prefix)).map((key) => ({ key })) }),
  },
};
const { onRequestPost: loginSession, onRequestGet: getSession, onRequestDelete: logoutSession } = await import("../functions/api/auth.js");
const loginSessionResponse = await loginSession({
  request: new Request("https://example.com/api/auth", { headers: { "x-admin-password": "secret", "cf-connecting-ip": "192.0.2.50" } }),
  env: sessionEnv,
});
const loginPayload = await loginSessionResponse.json();
assert(loginPayload.token && !loginSessionResponse.headers.has("set-cookie"), "login should return a signed token without setting a cookie");
const restoredSession = await (await getSession({ request: new Request("https://example.com/api/auth", { headers: { "x-admin-token": loginPayload.token } }), env: sessionEnv })).json();
assert(restoredSession.authenticated, "admin token should restore the tab session");
const logoutSessionResponse = await logoutSession({ request: new Request("https://example.com/api/auth", { method: "DELETE" }) });
assert((await logoutSessionResponse.json()).ok && !logoutSessionResponse.headers.has("set-cookie"), "logout should require only client-side token removal");

const { imageVisibility, canReadImage, createShareToken, hashShareToken, verifyShareToken } = await import("../functions/_shared/access.js");
assert(imageVisibility({}) === "private", "legacy images should default to private");
assert(imageVisibility({ visibility: "invalid" }) === "private", "invalid visibility should default to private");
assert(await canReadImage(new Request("https://example.com/image"), { ADMIN_PASSWORD: "secret" }, { visibility: "public" }), "public images should be anonymous-readable");
assert(!(await canReadImage(new Request("https://example.com/image"), { ADMIN_PASSWORD: "secret" }, { visibility: "private" })), "private images should reject anonymous reads");
const standaloneShareToken = createShareToken();
const standaloneShareHash = await hashShareToken(standaloneShareToken);
assert(standaloneShareToken.length === 64 && standaloneShareHash.length === 64, "share tokens and hashes should use 256-bit hex values");
assert(await verifyShareToken(standaloneShareToken, standaloneShareHash), "valid share tokens should verify");
const tamperedShareToken = `${standaloneShareToken.slice(0, -1)}${standaloneShareToken.endsWith("0") ? "1" : "0"}`;
assert(!(await verifyShareToken(tamperedShareToken, standaloneShareHash)), "tampered share tokens should fail");

const collectionObjects = new Map([
  ["collections/_index.json", []],
  ["meta/image-1.json", { id: "image-1", name: "image-1.jpg", uploadedAt: "2026-01-01T00:00:00.000Z", tags: ["旧标签"], collectionIds: [], visibility: "private", hidden: false }],
  ["meta/_index.json", [{ id: "image-1", name: "image-1.jpg", uploadedAt: "2026-01-01T00:00:00.000Z", tags: ["旧标签"], collectionIds: [], visibility: "private", hidden: false }]],
]);
const collectionBucket = {
  get: async (key) => collectionObjects.has(key) ? { json: async () => structuredClone(collectionObjects.get(key)) } : null,
  put: async (key, body) => collectionObjects.set(key, JSON.parse(body)),
  list: async ({ prefix }) => ({
    objects: [...collectionObjects.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })),
    truncated: false,
  }),
};
const collectionEnv = { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: collectionBucket };
const { onRequestPost: createCollection, onRequestPatch: patchCollection, onRequestDelete: deleteCollection } = await import("../functions/api/collections.js");
const createdCollectionResponse = await createCollection({
  request: new Request("https://example.com/api/collections", {
    method: "POST",
    headers: { "content-type": "application/json", ...tokenHeaders },
    body: JSON.stringify({ name: "  收藏  ", visibility: "private" }),
  }),
  env: collectionEnv,
});
assert(createdCollectionResponse.status === 201, "admin should create a collection");
const createdCollection = (await createdCollectionResponse.json()).collection;
const { onRequestPatch: patchImage } = await import("../functions/api/images/[id].js");
const patchedImageResponse = await patchImage({
  request: new Request("https://example.com/api/images/image-1", {
    method: "PATCH",
    headers: { "content-type": "application/json", ...tokenHeaders },
    body: JSON.stringify({ tags: [" 新标签 ", "新标签", ""], collectionIds: [createdCollection.id], visibility: "private" }),
  }),
  params: { id: "image-1" },
  env: collectionEnv,
});
assert(patchedImageResponse.status === 200, "admin should update image organization metadata");
assert(collectionObjects.get("meta/image-1.json").tags.join() === "新标签", "tag updates should trim and deduplicate");
assert(collectionObjects.get("meta/image-1.json").collectionIds[0] === createdCollection.id, "image should join a collection");
assert(collectionObjects.get("meta/_index.json")[0].visibility === "private", "collection visibility should control the aggregate index");
const conflictingCollectionResponse = await createCollection({
  request: new Request("https://example.com/api/collections", {
    method: "POST",
    headers: { "content-type": "application/json", ...tokenHeaders },
    body: JSON.stringify({ name: "公开合集", visibility: "public" }),
  }),
  env: collectionEnv,
});
const conflictingCollection = (await conflictingCollectionResponse.json()).collection;
const conflictResponse = await patchImage({
  request: new Request("https://example.com/api/images/image-1", {
    method: "PATCH",
    headers: { "content-type": "application/json", ...tokenHeaders },
    body: JSON.stringify({ collectionIds: [createdCollection.id, conflictingCollection.id] }),
  }),
  params: { id: "image-1" },
  env: collectionEnv,
});
assert(conflictResponse.status === 409, "an image cannot belong to collections with conflicting visibility");
const collectionShareResponse = await patchImage({
  request: new Request("https://example.com/api/images/image-1", {
    method: "PATCH",
    headers: { "content-type": "application/json", ...tokenHeaders },
    body: JSON.stringify({ share: "rotate" }),
  }),
  params: { id: "image-1" },
  env: collectionEnv,
});
assert(collectionShareResponse.status === 409, "collection visibility should block standalone image sharing");
collectionObjects.set("meta/_index.json", [{ id: "image-1", collectionIds: [null], visibility: "private", hidden: false }]);
const collectionVisibilityResponse = await patchCollection({
  request: new Request("https://example.com/api/collections", {
    method: "PATCH",
    headers: { "content-type": "application/json", ...tokenHeaders },
    body: JSON.stringify({ id: createdCollection.id, visibility: "public" }),
  }),
  env: collectionEnv,
});
assert(collectionVisibilityResponse.status === 200, "admin should change collection visibility");
const { onRequestGet: listImagesFromProjection } = await import("../functions/api/images/index.js");
const healedAfterVisibilityChange = await (await listImagesFromProjection({
  request: new Request("https://example.com/api/images", { headers: tokenHeaders }),
  env: collectionEnv,
})).json();
assert(healedAfterVisibilityChange.images[0].visibility === "public" && healedAfterVisibilityChange.images[0].collectionIds[0] === createdCollection.id, "collection visibility changes should scan meta when a typed index is invalid, then list should rebuild it");
assert(collectionObjects.get("meta/image-1.json").visibility === "public" && collectionObjects.get("meta/_index.json")[0].visibility === "public", "collection visibility changes should synchronize member metadata and the aggregate index");
collectionObjects.set("meta/_index.json", [{ id: "image-1", collectionIds: [null], visibility: "public", hidden: false }]);
const deletedCollectionResponse = await deleteCollection({
  request: new Request("https://example.com/api/collections", {
    method: "DELETE",
    headers: { "content-type": "application/json", ...tokenHeaders },
    body: JSON.stringify({ id: createdCollection.id }),
  }),
  env: collectionEnv,
});
assert(deletedCollectionResponse.status === 200, "admin should delete a collection");
assert(collectionObjects.get("meta/image-1.json").collectionIds.length === 0, "deleting a collection should remove image membership");
await listImagesFromProjection({
  request: new Request("https://example.com/api/images", { headers: tokenHeaders }),
  env: collectionEnv,
});
assert(collectionObjects.get("meta/_index.json")[0].collectionIds.length === 0, "collection deletion should scan meta when a typed index is invalid, then list should rebuild it");
const firstShareResponse = await patchImage({
  request: new Request("https://example.com/api/images/image-1", {
    method: "PATCH",
    headers: { "content-type": "application/json", ...tokenHeaders },
    body: JSON.stringify({ share: "rotate" }),
  }),
  params: { id: "image-1" },
  env: collectionEnv,
});
const firstShare = await firstShareResponse.json();
assert(firstShare.shareToken && collectionObjects.get("meta/image-1.json").visibility === "unlisted", "rotating a share link should return a token and set unlisted visibility");
assert(!("shareTokenHash" in collectionObjects.get("meta/_index.json")[0]), "share hashes must not enter the aggregate index");
assert(!JSON.stringify(firstShare.image).includes("shareTokenHash"), "share hashes must not enter API image metadata");
const secondShareResponse = await patchImage({
  request: new Request("https://example.com/api/images/image-1", {
    method: "PATCH",
    headers: { "content-type": "application/json", ...tokenHeaders },
    body: JSON.stringify({ share: "rotate" }),
  }),
  params: { id: "image-1" },
  env: collectionEnv,
});
const secondShare = await secondShareResponse.json();
const rotatedHash = collectionObjects.get("meta/image-1.json").shareTokenHash;
assert(!(await verifyShareToken(firstShare.shareToken, rotatedHash)) && await verifyShareToken(secondShare.shareToken, rotatedHash), "rotating should invalidate the previous share token");
await patchImage({
  request: new Request("https://example.com/api/images/image-1", {
    method: "PATCH",
    headers: { "content-type": "application/json", ...tokenHeaders },
    body: JSON.stringify({ share: "revoke" }),
  }),
  params: { id: "image-1" },
  env: collectionEnv,
});
assert(collectionObjects.get("meta/image-1.json").visibility === "private" && !("shareTokenHash" in collectionObjects.get("meta/image-1.json")), "revoking should clear the hash and make the image private");
const hiddenResponse = await patchImage({
  request: new Request("https://example.com/api/images/image-1", {
    method: "PATCH",
    headers: { "content-type": "application/json", ...tokenHeaders },
    body: JSON.stringify({ hidden: true }),
  }),
  params: { id: "image-1" },
  env: collectionEnv,
});
assert(hiddenResponse.status === 200 && collectionObjects.get("meta/image-1.json").hidden === true && collectionObjects.get("meta/_index.json")[0].hidden === true, "hidden should round-trip through image metadata and the aggregate index");

const listItems = [
  { id: "private-image", name: "private.jpg", uploadedAt: "2026-01-02T00:00:00.000Z", tags: [], collectionIds: [], visibility: "private", hidden: false },
  { id: "public-image", name: "public.jpg", uploadedAt: "2026-01-03T00:00:00.000Z", tags: [], collectionIds: [], visibility: "public", hidden: false },
];
const listEnv = {
  ADMIN_PASSWORD: "secret",
  IMAGE_BUCKET: {
    get: async (key) => key === "meta/_index.json" ? { json: async () => structuredClone(listItems) } : null,
  },
};
const { onRequestGet: listImages } = await import("../functions/api/images/index.js");
const anonymousList = await (await listImages({ request: new Request("https://example.com/api/images"), env: listEnv })).json();
assert(anonymousList.images.length === 1 && anonymousList.images[0].id === "public-image", "anonymous lists should contain public images only");
listItems.push({ id: "fresh-image", name: "fresh.jpg", uploadedAt: "2026-01-04T00:00:00.000Z", tags: [], collectionIds: [], visibility: "public", hidden: false });
const freshAnonymousList = await (await listImages({ request: new Request("https://example.com/api/images"), env: listEnv })).json();
assert(freshAnonymousList.images.length === 2, "each list request should read fresh aggregate metadata");
const adminList = await (await listImages({
  request: new Request("https://example.com/api/images", { headers: tokenHeaders }),
  env: listEnv,
})).json();
assert(adminList.images.length === 3, "admin lists should contain every visibility");

let mediaMeta = {
  id: "private-image",
  name: "private.jpg",
  imageKey: "images/private-image.jpg",
  thumbnailKey: "thumbs/private-image.jpg",
  contentType: "image/jpeg",
  thumbnailContentType: "image/jpeg",
  visibility: "private",
};
const mediaEnv = {
  ADMIN_PASSWORD: "secret",
  IMAGE_BUCKET: {
    get: async (key) => {
      if (key === "meta/private-image.json") return { json: async () => structuredClone(mediaMeta) };
      if (key === mediaMeta.imageKey || key === mediaMeta.thumbnailKey) return { body: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) };
      return null;
    },
  },
};
const adminHeaders = tokenHeaders;
const { onRequestGet: getImage } = await import("../functions/api/images/[id].js");
const { onRequestGet: getRawImage } = await import("../functions/api/raw/[id].js");
const { onRequestGet: getLargeImage } = await import("../functions/api/large/[id].js");
const { onRequestGet: getThumbnail } = await import("../functions/api/thumb/[id].js");
const privateMetaResponse = await getImage({ request: new Request("https://example.com/api/images/private-image"), params: { id: "private-image" }, env: mediaEnv });
const privateRawResponse = await getRawImage({ request: new Request("https://example.com/api/raw/private-image"), params: { id: "private-image" }, env: mediaEnv });
const privateLargeResponse = await getLargeImage({ request: new Request("https://example.com/api/large/private-image"), params: { id: "private-image" }, env: mediaEnv });
const privateThumbResponse = await getThumbnail({ request: new Request("https://example.com/api/thumb/private-image"), params: { id: "private-image" }, env: mediaEnv });
assert([privateMetaResponse, privateRawResponse, privateLargeResponse, privateThumbResponse].every((response) => response.status === 404), "anonymous private metadata and media should all return 404");
const adminRawResponse = await getRawImage({
  request: new Request("https://example.com/api/raw/private-image", { headers: adminHeaders }),
  params: { id: "private-image" },
  env: mediaEnv,
});
assert(adminRawResponse.status === 200 && adminRawResponse.headers.get("cache-control") === "private, no-store", "admin private media should bypass public caching");
mediaMeta = { ...mediaMeta, visibility: "public" };
const publicRawResponse = await getRawImage({ request: new Request("https://example.com/api/raw/private-image"), params: { id: "private-image" }, env: mediaEnv });
assert(publicRawResponse.status === 200 && publicRawResponse.headers.get("cache-control")?.includes("immutable"), "public media should keep immutable caching");
const mediaShareToken = createShareToken();
mediaMeta = { ...mediaMeta, visibility: "unlisted", shareTokenHash: await hashShareToken(mediaShareToken) };
const sharedMetaResponse = await getImage({
  request: new Request(`https://example.com/api/images/private-image?share=${mediaShareToken}`),
  params: { id: "private-image" },
  env: mediaEnv,
});
const sharedMeta = await sharedMetaResponse.json();
const sharedRawResponse = await getRawImage({ request: new Request(`https://example.com/api/raw/private-image?share=${mediaShareToken}`), params: { id: "private-image" }, env: mediaEnv });
const sharedLargeResponse = await getLargeImage({ request: new Request(`https://example.com/api/large/private-image?share=${mediaShareToken}`), params: { id: "private-image" }, env: mediaEnv });
const sharedThumbResponse = await getThumbnail({ request: new Request(`https://example.com/api/thumb/private-image?share=${mediaShareToken}`), params: { id: "private-image" }, env: mediaEnv });
assert([sharedMetaResponse, sharedRawResponse, sharedLargeResponse, sharedThumbResponse].every((response) => response.status === 200), "valid share tokens should open metadata, raw images, large images, and thumbnails");
assert(sharedMeta.image.rawUrl.includes("share=") && sharedMeta.image.largeUrl.includes("share=") && sharedMeta.image.thumbnailUrl.includes("share=") && sharedMeta.image.pageUrl.includes("share="), "shared metadata should preserve the token in every image URL");
assert(!JSON.stringify(sharedMeta).includes("shareTokenHash"), "shared metadata must not expose the stored hash");
assert(sharedRawResponse.headers.get("cache-control") === "private, no-store" && sharedLargeResponse.headers.get("cache-control") === "private, no-store", "shared media should not enter public caches");
const wrongShareResponse = await getRawImage({ request: new Request("https://example.com/api/raw/private-image?share=wrong"), params: { id: "private-image" }, env: mediaEnv });
const wrongLargeShareResponse = await getLargeImage({ request: new Request("https://example.com/api/large/private-image?share=wrong"), params: { id: "private-image" }, env: mediaEnv });
assert(wrongShareResponse.status === 404 && wrongLargeShareResponse.status === 404, "invalid share tokens should return 404");

const form = new FormData();
form.set("image", new File(["<svg/>"], "attack.svg", { type: "image/svg+xml" }));
const { onRequestPost: uploadImage } = await import("../functions/api/images/index.js");
const unsafeUpload = await uploadImage({
  request: new Request("https://example.com/api/images", {
    method: "POST",
    headers: tokenHeaders,
    body: form,
  }),
  env: { ADMIN_PASSWORD: "secret" },
});
assert(unsafeUpload.status === 400, "SVG uploads should be rejected before storage");

const spoofedForm = new FormData();
spoofedForm.set("image", new File(["not a png"], "attack.png", { type: "image/png" }));
const spoofedUpload = await uploadImage({
  request: new Request("https://example.com/api/images", {
    method: "POST",
    headers: tokenHeaders,
    body: spoofedForm,
  }),
  env: { ADMIN_PASSWORD: "secret" },
});
assert(spoofedUpload.status === 400, "spoofed image MIME types should be rejected by signature");

const storedObjects = new Set();
const raceForm = new FormData();
const jpegHeader = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
raceForm.set("image", new File([jpegHeader], "image.jpg", { type: "image/jpeg" }));
raceForm.set("thumbnail", new File([jpegHeader], "thumb.jpg", { type: "image/jpeg" }));
const failedUpload = await uploadImage({
  request: new Request("https://example.com/api/images", {
    method: "POST",
    headers: tokenHeaders,
    body: raceForm,
  }),
  env: {
    ADMIN_PASSWORD: "secret",
    AI: { run: async (_model, input) => input.prompt === "agree" ? {} : ({ response: { tags: ["测试"] } }) },
    IMAGE_BUCKET: {
      put: async (key) => {
        if (key.startsWith("images/")) throw new Error("simulated write failure");
        if (key.startsWith("thumbs/")) await new Promise((resolve) => setTimeout(resolve, 10));
        storedObjects.add(key);
      },
      delete: async (key) => storedObjects.delete(key),
    },
  },
});
assert(failedUpload.status === 500, "partial R2 write failures should return 500");
assert(storedObjects.size === 0, "partial R2 write failures should leave no orphan objects");

const backfillMetas = new Map(
  Array.from({ length: 12 }, (_, index) => [`meta/${index}.json`, { imageKey: `images/${index}`, tags: [] }]),
);
let metaGets = 0;
const { onRequestPost: backfillTags } = await import("../functions/api/tags/backfill.js");
const backfillEnv = {
  ADMIN_PASSWORD: "secret",
  AI: { run: async () => ({ response: { tags: ["测试"] } }) },
  IMAGE_BUCKET: {
    list: async () => ({ objects: [...backfillMetas.keys()].map((key) => ({ key })), truncated: false }),
    get: async (key) => {
      if (backfillMetas.has(key)) {
        metaGets += 1;
        return { json: async () => backfillMetas.get(key) };
      }
      return { body: new Uint8Array([1]) };
    },
    put: async (key, body) => backfillMetas.set(key, JSON.parse(body)),
    delete: async () => {},
  },
};
let cursor = null;
for (let batch = 0; batch < 3; batch += 1) {
  const response = await backfillTags({
    request: new Request("https://example.com/api/tags/backfill", {
      method: "POST",
      headers: { "content-type": "application/json", ...tokenHeaders },
      body: JSON.stringify({ limit: 5, cursor }),
    }),
    env: backfillEnv,
  });
  const data = await response.json();
  cursor = data.cursor;
  if (!data.remaining) break;
}
assert(
  metaGets >= 12 && metaGets <= 24,
  "tag backfill cursor must not rescan earlier metadata, and must spend at most one extra read per image to re-check the ACL snapshot before writing tags",
);

const blockedRequest = new Request("https://example.com/api/auth", {
  headers: { "x-admin-password": "secret", "cf-connecting-ip": "192.0.2.30" },
});
const blockedRateKeys = new Set();
const blockedRateBucket = {
  put: async (key) => blockedRateKeys.add(key),
  list: async ({ prefix }) => ({ objects: [...blockedRateKeys].filter((key) => key.startsWith(prefix)).map((key) => ({ key })) }),
  delete: async (key) => blockedRateKeys.delete(key),
};
for (let attempt = 0; attempt < 5; attempt += 1) {
  assert((await authenticateAdmin(blockedRequest, { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: blockedRateBucket })).ok, "login attempts within the shared limit should pass");
}
const blockedResult = await authenticateAdmin(blockedRequest, { ADMIN_PASSWORD: "secret", IMAGE_BUCKET: blockedRateBucket });
assert(!blockedResult.ok, "login attempts beyond the shared limit should be blocked");
assert(blockedResult.reason === "rate-limited", "a rate-limited login must be reported as rate-limited so the endpoint can answer 429 instead of 401");

const { onRequestGet: getImagePage } = await import("../functions/i/[id].js");
const ogTemplate = '<!doctype html><html><head><title>Lucia Image</title><meta property="og:title" content="Lucia Image"><meta property="og:description" content="default"><meta property="og:url" content="https://bonvoyage.dpdns.org"></head><body><div id="app"></div></body></html>';
const ogMetas = new Map([
  ["meta/pub-1.json", { id: "pub-1", name: "sunset.jpg", width: 1920, height: 1080, tags: ["日落"], visibility: "public" }],
  ["meta/priv-1.json", { id: "priv-1", name: "secret-photo.jpg", width: 800, height: 600, tags: ["私密"], visibility: "private" }],
  ["meta/unl-1.json", { id: "unl-1", name: "unlisted-photo.jpg", width: 800, height: 600, tags: ["链接"], visibility: "unlisted" }],
]);
const ogEnv = {
  ASSETS: { fetch: async () => new Response(ogTemplate, { headers: { "content-type": "text/html; charset=utf-8" } }) },
  IMAGE_BUCKET: { get: async (key) => (ogMetas.has(key) ? { json: async () => structuredClone(ogMetas.get(key)) } : null) },
};
const publicPageHtml = await (await getImagePage({ request: new Request("https://bonvoyage.dpdns.org/i/pub-1"), params: { id: "pub-1" }, env: ogEnv })).text();
assert(publicPageHtml.includes('property="og:image" content="https://bonvoyage.dpdns.org/api/large/pub-1"'), "public /i/:id should inject og:image pointing to /api/large/:id");
const privatePageHtml = await (await getImagePage({ request: new Request("https://bonvoyage.dpdns.org/i/priv-1"), params: { id: "priv-1" }, env: ogEnv })).text();
const unlistedPageHtml = await (await getImagePage({ request: new Request("https://bonvoyage.dpdns.org/i/unl-1?share=abc"), params: { id: "unl-1" }, env: ogEnv })).text();
assert(!privatePageHtml.includes("secret-photo.jpg") && !privatePageHtml.includes("og:image"), "private /i/:id must not leak image metadata or og:image");
assert(!unlistedPageHtml.includes("unlisted-photo.jpg") && !unlistedPageHtml.includes("og:image"), "unlisted /i/:id must not leak image metadata or og:image");

console.log("self-check passed");

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
