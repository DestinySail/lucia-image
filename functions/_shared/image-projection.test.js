import assert from "node:assert/strict";
import { test } from "node:test";
import { isImageIndex, projectImage } from "./image-projection.js";

test("projectImage owns the complete list and detail field set", () => {
  const meta = {
    id: "image-1",
    name: "photo.jpg",
    size: 1024,
    thumbnailSize: 128,
    tags: ["旅行"],
    collectionIds: ["collection-1"],
    visibility: "public",
    hidden: true,
    width: 1200,
    height: 800,
    uploadedAt: "2026-07-21T00:00:00.000Z",
    contentType: "image/jpeg",
  };

  assert.deepEqual(projectImage(meta), {
    id: "image-1",
    name: "photo.jpg",
    size: 1024,
    thumbnailSize: 128,
    tags: ["旅行"],
    collectionIds: ["collection-1"],
    visibility: "public",
    hidden: true,
    width: 1200,
    height: 800,
    uploadedAt: "2026-07-21T00:00:00.000Z",
    contentType: "image/jpeg",
    thumbnailUrl: "/api/thumb/image-1?v=128",
    largeUrl: "/api/large/image-1",
    rawUrl: "/api/raw/image-1",
    pageUrl: "/i/image-1",
  });
});

test("projectImage applies safe historical metadata defaults", () => {
  const image = projectImage({ id: "legacy", collectionIds: [null, "collection-1", 7], visibility: "invalid" });

  assert.deepEqual(image.tags, []);
  assert.deepEqual(image.collectionIds, ["collection-1"]);
  assert.equal(image.visibility, "private");
  assert.equal(image.hidden, false);
  assert.equal(image.thumbnailSize, null);
});

test("isImageIndex rejects legacy entries missing collection and access fields", () => {
  const item = projectImage({
    id: "image-1",
    name: "photo.jpg",
    uploadedAt: "2026-07-21T00:00:00.000Z",
    collectionIds: [],
    visibility: "private",
    hidden: false,
  });
  const { collectionIds: _collectionIds, ...withoutCollectionIds } = item;

  assert.equal(isImageIndex([item]), true);
  assert.equal(isImageIndex([withoutCollectionIds]), false);
  assert.equal(isImageIndex([{ ...item, collectionIds: [null] }]), false);
  assert.equal(isImageIndex([{ ...item, visibility: "legacy" }]), false);
  assert.equal(isImageIndex([{ ...item, hidden: 0 }]), false);
});

test("projectImage coerces name and uploadedAt to strings for legacy metadata", () => {
  const legacy = projectImage({ id: "legacy" });

  assert.equal(legacy.name, "");
  assert.equal(legacy.uploadedAt, "");
  assert.equal(projectImage({ id: "x", name: 7 }).name, "7");
  assert.equal(typeof projectImage({ id: "x", uploadedAt: 0 }).uploadedAt, "string");
});

test("isImageIndex rejects entries whose name/uploadedAt are not strings", () => {
  const item = projectImage({
    id: "image-1",
    name: "photo.jpg",
    uploadedAt: "2026-07-21T00:00:00.000Z",
    collectionIds: [],
    visibility: "private",
    hidden: false,
  });

  assert.equal(isImageIndex([item]), true);
  assert.equal(isImageIndex([{ ...item, name: undefined }]), false);
  assert.equal(isImageIndex([{ ...item, name: 42 }]), false);
  assert.equal(isImageIndex([{ ...item, uploadedAt: undefined }]), false);
  assert.equal(isImageIndex([{ ...item, uploadedAt: 0 }]), false);
});
