import { Context } from "hono";
import { db } from "../db";
import { categoriesTable, MAX_CATEGORY_LEVEL } from "../db/schema/categories";
import { eq, and, inArray } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { getLogger } from "hono-pino";
import { buildCategoryTree } from "../utils/builCategoryTree";
import { Category, CategoryWithRelations } from "../types";
import {
  cacheGet,
  cacheGetOrSet,
  cacheSet,
  categoriesByLevelKey,
  categoriesListKey,
  categorySlugKey,
  getCategoriesVersion,
} from "../utils/catalogCache";
import { purgeAfterCategoryWrite } from "../utils/purgeCatalog";
import { reindexProductsByCategoryId } from "../search";

export const getCategories = async (c: Context) => {
  const ver = await getCategoriesVersion();
  const payload = await cacheGetOrSet(categoriesListKey(ver), async () => {
    const categories = await db.query.categoriesTable.findMany();
    return {
      success: true,
      data: categories,
      message: "Categories retrieved successfully",
    };
  });

  return c.json(payload);
};

// Get categories by id
export const getCategoriesById = async (c: Context) => {
  const { id } = c.req.param();
  const numId = parseInt(id);

  const category = await db.query.categoriesTable.findFirst({
    where: eq(categoriesTable.id, numId),
  });

  return c.json({
    success: true,
    data: category,
    message: `id ${numId} categories retrieved successfully`,
  });
};

export const getCategoryBySlug = async (c: Context) => {
  const { slug } = c.req.param();
  const ver = await getCategoriesVersion();
  const key = categorySlugKey(ver, slug);

  const cached = await cacheGet<{
    success: true;
    data: typeof categoriesTable.$inferSelect;
    message: string;
  }>(key);

  if (cached.hit) {
    return c.json(cached.value);
  }

  const category = await db.query.categoriesTable.findFirst({
    where: eq(categoriesTable.slug, slug),
  });

  if (!category) {
    throw new HTTPException(404, {
      message: "Category not found.",
    });
  }

  const payload = {
    success: true as const,
    data: category,
    message: "Category retrieved successfully",
  };
  await cacheSet(key, payload);
  return c.json(payload);
};

// Create parent category (level 1)
export const createParentCategory = async (c: Context) => {
  const body = await c.req.json();

  const newCategory = await db
    .insert(categoriesTable)
    .values({
      name: body.name,
      slug: body.slug,
      description: body.description,
      isParent: true,
      level: 1,
      parentImage: body.parentImage,
      parentBanner: body.parentBanner,
      isActive: body.isActive ?? true,
      sortOrder: body.sortOrder ?? 0,
    })
    .returning();

  await purgeAfterCategoryWrite({ slugs: [newCategory[0].slug] });

  return c.json({
    success: true,
    data: newCategory[0],
    message: "Parent category created successfully",
  });
};

// Shared helper for nested categories (levels 2, 3, 4)
const createNestedCategory = async (
  c: Context,
  expectedParentLevel: number,
  newLevel: number,
  label: string,
) => {
  const body = await c.req.json();

  const [parentCategory] = await db
    .select()
    .from(categoriesTable)
    .where(
      and(
        eq(categoriesTable.id, body.parentId),
        eq(categoriesTable.level, expectedParentLevel),
      ),
    )
    .limit(1);

  if (!parentCategory) {
    throw new HTTPException(400, {
      message: `Parent category not found or is not a level ${expectedParentLevel} category.`,
    });
  }

  const [newCategory] = await db
    .insert(categoriesTable)
    .values({
      name: body.name,
      slug: body.slug,
      description: body.description,
      isParent: false,
      level: newLevel,
      parentId: body.parentId,
      image: body.image,
      color: body.color,
      icon: body.icon,
      isActive: body.isActive ?? true,
      sortOrder: body.sortOrder ?? 0,
    })
    .returning();

  await purgeAfterCategoryWrite({ slugs: [newCategory.slug] });

  return c.json({
    success: true,
    data: newCategory,
    message: `${label} category created successfully`,
  });
};

// Create child category (level 2)
export const createChildCategory = (c: Context) =>
  createNestedCategory(c, 1, 2, "Child");

// Create subchild category (level 3)
export const createSubChildCategory = (c: Context) =>
  createNestedCategory(c, 2, 3, "Subchild");

// Create leaf category (level 4)
export const createLeafCategory = (c: Context) =>
  createNestedCategory(c, 3, 4, "Leaf");

// Legacy function for backward compatibility
export const createCategory = async (c: Context) => {
  const body = await c.req.json();

  const newCategory = await db
    .insert(categoriesTable)
    .values({
      name: body.name,
      slug: body.slug || body.name.toLowerCase().replace(/\s+/g, "-"),
      image: body.image,
      isParent: false,
      level: 1,
      isActive: true,
      sortOrder: 0,
    })
    .returning();

  await purgeAfterCategoryWrite({ slugs: [newCategory[0].slug] });

  return c.json({
    success: true,
    data: newCategory[0],
    message: "Category created successfully",
  });
};

export const deleteCategory = async (c: Context) => {
  const { id } = c.req.param();

  const [existing] = await db
    .select()
    .from(categoriesTable)
    .where(eq(categoriesTable.id, +id))
    .limit(1);

  const category = await db
    .delete(categoriesTable)
    .where(eq(categoriesTable.id, +id));

  if (category.rowCount === 0) {
    throw new HTTPException(404, {
      message: "Category not found.",
    });
  }

  await purgeAfterCategoryWrite({
    slugs: existing?.slug ? [existing.slug] : [],
  });

  return c.json({
    success: true,
    message: "Category deleted successfully.",
  });
};

// Delete all categories
export const deleteAllCategories = async (c: Context) => {
  const result = await db.delete(categoriesTable);

  await purgeAfterCategoryWrite();

  return c.json({
    success: true,
    message: `All categories deleted successfully. ${result.rowCount} categories were removed.`,
    deletedCount: result.rowCount,
  });
};

export const updateCategory = async (c: Context) => {
  const { id } = c.req.param();
  const body = await c.req.json();

  const existing = await db.query.categoriesTable.findFirst({
    where: eq(categoriesTable.id, +id),
  });

  if (!existing) {
    throw new HTTPException(404, {
      message: "Category not found.",
    });
  }

  const updateData: Record<string, unknown> = {
    updatedAt: new Date(),
  };

  if (body.name !== undefined) updateData.name = body.name;
  if (body.slug !== undefined) updateData.slug = body.slug;
  if (body.description !== undefined) updateData.description = body.description;
  if (body.isActive !== undefined) updateData.isActive = body.isActive;
  if (body.sortOrder !== undefined) updateData.sortOrder = body.sortOrder;

  if (existing.level === 1) {
    if (body.parentImage !== undefined)
      updateData.parentImage = body.parentImage;
    if (body.parentBanner !== undefined)
      updateData.parentBanner = body.parentBanner;
  } else {
    if (body.image !== undefined) updateData.image = body.image;
    if (body.color !== undefined) updateData.color = body.color;
    if (body.icon !== undefined) updateData.icon = body.icon;

    if (body.parentId !== undefined && body.parentId !== existing.parentId) {
      if (body.parentId === existing.id) {
        throw new HTTPException(400, {
          message: "A category cannot be its own parent.",
        });
      }

      const [newParent] = await db
        .select()
        .from(categoriesTable)
        .where(eq(categoriesTable.id, body.parentId))
        .limit(1);

      if (!newParent) {
        throw new HTTPException(400, {
          message: "New parent category not found.",
        });
      }

      // Collect all descendants to detect cycles and compute subtree height
      const descendants: { id: number; level: number }[] = [];
      let frontier = [existing.id];
      while (frontier.length > 0) {
        const children = await db
          .select({ id: categoriesTable.id, level: categoriesTable.level })
          .from(categoriesTable)
          .where(inArray(categoriesTable.parentId, frontier));
        if (children.length === 0) break;
        descendants.push(...children);
        frontier = children.map((ch) => ch.id);
      }

      if (descendants.some((d) => d.id === body.parentId)) {
        throw new HTTPException(400, {
          message: "Cannot move a category under one of its own descendants.",
        });
      }

      const newLevel = newParent.level + 1;
      const maxDescendantDepth = descendants.reduce(
        (max, d) => Math.max(max, d.level - existing.level),
        0,
      );

      if (newLevel + maxDescendantDepth > MAX_CATEGORY_LEVEL) {
        throw new HTTPException(400, {
          message: `Move exceeds maximum category depth of ${MAX_CATEGORY_LEVEL}.`,
        });
      }

      updateData.parentId = body.parentId;
      updateData.level = newLevel;

      const levelDelta = newLevel - existing.level;
      if (levelDelta !== 0 && descendants.length > 0) {
        for (const d of descendants) {
          await db
            .update(categoriesTable)
            .set({ level: d.level + levelDelta, updatedAt: new Date() })
            .where(eq(categoriesTable.id, d.id));
        }
      }
    }
  }

  const [category] = await db
    .update(categoriesTable)
    .set(updateData)
    .where(eq(categoriesTable.id, +id))
    .returning();

  await reindexProductsByCategoryId(category.id);
  await purgeAfterCategoryWrite({
    slugs: [existing.slug, category.slug].filter(Boolean),
  });

  return c.json({
    success: true,
    data: category,
    message: "Category updated successfully.",
  });
};

// Get categories by level
export const getCategoriesByLevel = async (c: Context) => {
  const { level } = c.req.param();
  const levelNum = parseInt(level);

  if (Number.isNaN(levelNum) || levelNum < 1 || levelNum > MAX_CATEGORY_LEVEL) {
    throw new HTTPException(400, {
      message: `Invalid level. Must be between 1 and ${MAX_CATEGORY_LEVEL}.`,
    });
  }

  const ver = await getCategoriesVersion();
  const payload = await cacheGetOrSet(
    categoriesByLevelKey(ver, levelNum),
    async () => {
      const categories = await db
        .select()
        .from(categoriesTable)
        .where(eq(categoriesTable.level, levelNum));

      return {
        success: true,
        data: categories,
        message: `Level ${levelNum} categories retrieved successfully`,
      };
    },
  );

  return c.json(payload);
};

// Get category full path (category → parent → grandparent → root) with children
export const getCategoryFullPath = async (c: Context) => {
  try {
    const { id } = c.req.param();
    const categoryId = +id;

    if (isNaN(categoryId)) {
      throw new HTTPException(400, {
        message: "Invalid category ID.",
      });
    }

    const category = (await db.query.categoriesTable.findFirst({
      where: eq(categoriesTable.id, categoryId),
      with: {
        parent: {
          with: {
            parent: {
              with: {
                parent: true,
              },
            },
          },
        },
      },
    })) as CategoryWithRelations | undefined;

    if (!category) {
      throw new HTTPException(404, {
        message: "Category not found.",
      });
    }

    const allDescendants = await db
      .select()
      .from(categoriesTable)
      .where(eq(categoriesTable.parentId, categoryId))
      .then(async (directChildren) => {
        if (directChildren.length === 0) return [];

        const allCategories: Category[] = [...directChildren];
        let currentLevel = directChildren.map((c) => c.id);

        while (currentLevel.length > 0) {
          const nextLevel = await db
            .select()
            .from(categoriesTable)
            .where(inArray(categoriesTable.parentId, currentLevel));

          if (nextLevel.length === 0) break;

          allCategories.push(...nextLevel);
          currentLevel = nextLevel.map((c) => c.id);
        }

        return allCategories;
      });

    const children = buildCategoryTree(allDescendants, categoryId);

    const response = {
      ...category,
      children,
    };

    return c.json({
      success: true,
      data: response,
      message: "Category full path retrieved successfully",
    });
  } catch (error) {
    if (error instanceof HTTPException) {
      throw error;
    }

    getLogger(c).error(
      { err: error, categoryId: +c.req.param("id") },
      "category_full_path_failed",
    );
    throw new HTTPException(500, {
      message: "Internal server error while retrieving category.",
    });
  }
};
