# PicGo upload and album research

## Sources inspected

- PicGo repository `dev` at commit `77f1ed16b7560a2a6749fcd11631af1c452c6b59`.
- PicGo GUI upload orchestration: `src/main/apis/gui/index.ts:75-96`.
- PicGo local album adapter: `src/renderer/adapters/album.ts:12-23`.
- PicGo album loading and cloud pagination: `src/renderer/components/main/album/picgo-album.tsx:138-289`.
- npm package `picgo-plugin-s3-lls@1.0.2`, whose package metadata points to `https://github.com/wayjam/picgo-plugin-s3`.
- Current Lucia Image upload, list, index, access, collection, thumbnail, Masonry, and PhotoSwipe paths.

## Confirmed PicGo behavior

1. `uploader.upload(input)` returns successful output records.
2. GUI orchestration then loops over those records and `await AlbumDB.getInstance().insert(imgs[i])` before emitting `UPDATE_ALBUM`.
3. The local album adapter reads the local album DB in descending order. It does not list the S3 bucket to reconstruct the album.
4. PicGo Cloud is a separate remote album path with `limit`/`offset`, a loading lock, and first-page replacement versus later-page append.
5. `s3-lls` configures an S3 client and runs object upload tasks. It does not provide PicGo's album database or album listing.

## Current Lucia Image behavior

1. The browser supports file picker, drag/drop, clipboard files, and URL transfer.
2. `UPLOAD_CONCURRENCY = 3` runs independent `POST /api/images` requests concurrently.
3. Each request safely writes distinct media/meta keys, but then independently reads and rewrites `meta/_index.json`.
4. The browser prepends each returned record immediately, so the current session can look correct even when a later reload reveals a lost aggregate-index entry.
5. List requests read the aggregate index once per cursor page and enforce visibility before returning records.
6. Protected cards require authenticated fetches and Blob URLs because `<img>` cannot attach the admin header. The current implementation already uses intersection lookahead and an LRU capped at 40.

## Decision

Use the existing R2 aggregate index as the cloud equivalent of PicGo's album DB. Change the upload unit from one index mutation per image to one index mutation per bounded batch, and reuse compatible in-memory album state on route returns. This preserves the web/security model while removing the known upload race and avoidable repeat work.

Do not adopt the S3 plugin or a local persistent database: the R2 binding already covers storage without exposing access keys, and persistent private browser caches would conflict with the existing tab-scoped privacy model.
