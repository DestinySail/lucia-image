import type { ImageCollection, ImageItem } from "../types";

type MembershipImage = Pick<ImageItem, "id" | "collectionIds">;
type MembershipCollection = Pick<ImageCollection, "id" | "visibility">;

export function createCollectionAddPlan(
  images: MembershipImage[],
  target: MembershipCollection,
  collections: readonly MembershipCollection[],
) {
  const visibilityById = new Map(collections.map((collection) => [collection.id, collection.visibility]));
  const additions: MembershipImage[] = [];
  let alreadyCount = 0;
  let conflictCount = 0;

  for (const image of images) {
    const collectionIds = image.collectionIds || [];
    if (collectionIds.includes(target.id)) {
      alreadyCount += 1;
    } else if (collectionIds.some((id) => {
      const visibility = visibilityById.get(id);
      return visibility !== undefined && visibility !== target.visibility;
    })) {
      conflictCount += 1;
    } else {
      additions.push(image);
    }
  }

  return {
    alreadyCount,
    conflictCount,
    updates: conflictCount ? [] : additions.map((image) => ({
      id: image.id,
      patch: { collectionIds: [...(image.collectionIds || []), target.id] },
    })),
  };
}
