import { and, eq } from "drizzle-orm";
import { db } from "../../db";
import { brandsTable } from "../../db/schema/brands";
import {
  categoriesTable,
  MAX_CATEGORY_LEVEL,
} from "../../db/schema/categories";
import type { NormalizedBrand, NormalizedCategory } from "../types";
import { syncSingleImage } from "./imageSync";

export type CategoryMapEntry = {
  id: number;
  level: number;
};

/** Sorts categories so supplied parents are processed before their children. */
const sortCategoriesTopologically = (
  categories: NormalizedCategory[],
): NormalizedCategory[] => {
  const byId = new Map(categories.map((category) => [category.externalId, category]));
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const ordered: NormalizedCategory[] = [];

  const visit = (category: NormalizedCategory) => {
    if (visited.has(category.externalId) || visiting.has(category.externalId)) return;
    visiting.add(category.externalId);

    const parent = category.parentExternalId
      ? byId.get(category.parentExternalId)
      : undefined;
    if (parent) visit(parent);

    visiting.delete(category.externalId);
    visited.add(category.externalId);
    ordered.push(category);
  };

  for (const category of categories) visit(category);
  return ordered;
};

const resolveUniqueCategorySlug = async (
  desiredSlug: string,
  externalId: string,
): Promise<string> => {
  const [collision] = await db
    .select({ id: categoriesTable.id })
    .from(categoriesTable)
    .where(eq(categoriesTable.slug, desiredSlug))
    .limit(1);

  return collision ? `${desiredSlug}-${externalId}` : desiredSlug;
};

export const syncCategories = async (
  sourceKey: string,
  categories: NormalizedCategory[],
): Promise<{
  map: Map<string, CategoryMapEntry>;
  created: number;
  updated: number;
}> => {
  const ordered = sortCategoriesTopologically(categories);
  const map = new Map<string, CategoryMapEntry>();
  let created = 0;
  let updated = 0;

  for (const category of ordered) {
    const parentEntry = category.parentExternalId
      ? map.get(category.parentExternalId)
      : undefined;
    const parentId = parentEntry?.id ?? null;
    const level = parentEntry
      ? Math.min(parentEntry.level + 1, MAX_CATEGORY_LEVEL)
      : 1;
    const isParent = level === 1;
    const imageUrl = category.image
      ? await syncSingleImage(sourceKey, category.image, "categories")
      : null;

    const [existing] = await db
      .select()
      .from(categoriesTable)
      .where(
        and(
          eq(categoriesTable.sourceKey, sourceKey),
          eq(categoriesTable.externalId, category.externalId),
        ),
      )
      .limit(1);

    if (existing) {
      await db
        .update(categoriesTable)
        .set({
          name: category.name,
          description: category.description ?? existing.description,
          parentId,
          level,
          isParent,
          ...(imageUrl ? { image: imageUrl } : {}),
          updatedAt: new Date(),
        })
        .where(eq(categoriesTable.id, existing.id));

      map.set(category.externalId, { id: existing.id, level });
      updated++;
    } else {
      const slug = await resolveUniqueCategorySlug(category.slug, category.externalId);
      const [inserted] = await db
        .insert(categoriesTable)
        .values({
          name: category.name,
          slug,
          description: category.description,
          parentId,
          level,
          isParent,
          image: imageUrl,
          sourceKey,
          externalId: category.externalId,
          isActive: true,
        })
        .returning({ id: categoriesTable.id, level: categoriesTable.level });

      map.set(category.externalId, { id: inserted.id, level: inserted.level });
      created++;
    }
  }

  return { map, created, updated };
};

export const syncBrands = async (
  sourceKey: string,
  brands: NormalizedBrand[],
): Promise<{
  map: Map<string, number>;
  created: number;
  updated: number;
}> => {
  const map = new Map<string, number>();
  let created = 0;
  let updated = 0;

  for (const brand of brands) {
    const logoUrl = brand.logoUrl
      ? await syncSingleImage(sourceKey, brand.logoUrl, "brands")
      : null;
    const [existing] = await db
      .select()
      .from(brandsTable)
      .where(
        and(
          eq(brandsTable.sourceKey, sourceKey),
          eq(brandsTable.externalId, brand.externalId),
        ),
      )
      .limit(1);

    if (existing) {
      await db
        .update(brandsTable)
        .set({
          name: brand.name,
          engName: brand.engName,
          ...(logoUrl ? { logoUrl } : {}),
        })
        .where(eq(brandsTable.id, existing.id));

      map.set(brand.externalId, existing.id);
      updated++;
    } else {
      const [inserted] = await db
        .insert(brandsTable)
        .values({
          name: brand.name,
          engName: brand.engName,
          slug: brand.slug,
          logoUrl,
          sourceKey,
          externalId: brand.externalId,
        })
        .returning({ id: brandsTable.id });

      map.set(brand.externalId, inserted.id);
      created++;
    }
  }

  return { map, created, updated };
};
