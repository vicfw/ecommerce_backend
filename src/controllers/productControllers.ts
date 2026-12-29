import {
  and,
  asc,
  desc,
  eq,
  exists,
  getTableColumns,
  gte,
  inArray,
  lte,
  max,
  min,
  or,
  sql,
  SQL,
} from "drizzle-orm";
import { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { getLogger } from "hono-pino";
import { db } from "../db";
import { badgesTable } from "../db/schema/badges";
import { badgesToProducts } from "../db/schema/badgesToProducts";
import { brandsTable } from "../db/schema/brands";
import { categoriesTable } from "../db/schema/categories";
import { productsTable } from "../db/schema/products";
import { productsToCategoriesTable } from "../db/schema/productsToCategories";
import { productVariantsTable } from "../db/schema/productVariants";
import {
  deleteProductDocument,
  MEILI_MAX_HITS,
  searchProductIds,
  upsertProductById,
} from "../search";
import { builderFunc } from "../utils";
import {
  cacheGet,
  cacheGetOrSet,
  cacheSet,
  getProductsVersion,
  hashQuery,
  productFiltersKey,
  productListKey,
  productSlugKey,
} from "../utils/catalogCache";
import { availableStockSql } from "../utils/inventory";
import { scheduleLowStockAlertSync } from "../utils/lowStockAlert";
import { purgeProductWrite } from "../utils/resolveProductPurgeTargets";

const slugify = (value: string) =>
  value
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-_]/g, "")
    .replace(/-+/g, "-");

const escapeIlikePattern = (value: string) =>
  value.replace(/[\\%_]/g, (char) => `\\${char}`);

const computeSellingPrice = (price: number, discount?: number | null) =>
  Math.max(0, Math.round(price * (1 - (discount ?? 0) / 100)));

const buildCategoryMembershipCondition = (categoryIds: number[]) =>
  or(
    inArray(productsTable.categoryId, categoryIds),
    exists(
      db
        .select({ productId: productsToCategoriesTable.productId })
        .from(productsToCategoriesTable)
        .where(
          and(
            eq(productsToCategoriesTable.productId, productsTable.id),
            inArray(productsToCategoriesTable.categoryId, categoryIds),
          ),
        ),
    ),
  )!;

const getProductWithRelations = (whereClause: SQL<unknown>) => {
  return db
    .select({
      ...getTableColumns(productsTable),
      availableQuantity: availableStockSql.as("availableQuantity"),
      // sql`…${table.col}` drops the table qualifier; qualify by hand in joins/subqueries.
      averageRating: sql<number>`
        COALESCE(
          (
            SELECT ROUND(AVG("comments"."rating")::numeric, 1)
            FROM "comments"
            WHERE "comments"."productId" = "products"."id"
              AND "comments"."isApproved" = true
          ),
          0
        )
      `.as("averageRating"),
      badges: sql<unknown[]>`
        COALESCE(
          (
            SELECT JSON_AGG(
              JSON_BUILD_OBJECT(
                'id', "badges"."id",
                'title', "badges"."title",
                'icon', "badges"."icon"
              )
            )
            FROM "badges_to_products"
            INNER JOIN "badges"
              ON "badges"."id" = "badges_to_products"."badge_id"
            WHERE "badges_to_products"."product_id" = "products"."id"
          ),
          '[]'::json
        )
      `.as("badges"),
      variants: sql<unknown[]>`
        COALESCE(
          (
            SELECT JSON_AGG(
              JSON_BUILD_OBJECT(
                'id', "product_variants"."id",
                'title', "product_variants"."title",
                'sku', "product_variants"."sku",
                'barcode', "product_variants"."barcode",
                'options', "product_variants"."options",
                'price', "product_variants"."price",
                'sellingPrice', "product_variants"."selling_price",
                'discountPercent', "product_variants"."discount_percent",
                'stock', "product_variants"."stock",
                'reservedQuantity', "product_variants"."reserved_quantity",
                'isUnlimitedStock', "product_variants"."is_unlimited_stock",
                'weight', "product_variants"."weight",
                'images', "product_variants"."images",
                'isDefault', "product_variants"."is_default",
                'isActive', "product_variants"."is_active"
              )
              ORDER BY "product_variants"."is_default" DESC, "product_variants"."id" ASC
            )
            FROM "product_variants"
            WHERE "product_variants"."product_id" = "products"."id"
          ),
          '[]'::json
        )
      `.as("variants"),
      categories: sql<unknown[]>`
        COALESCE(
          (
            SELECT JSON_AGG(
              JSON_BUILD_OBJECT(
                'id', "categories"."id",
                'name', "categories"."name",
                'slug', "categories"."slug",
                'level', "categories"."level",
                'isPrimary', "products_to_categories"."is_primary"
              )
              ORDER BY "products_to_categories"."is_primary" DESC, "categories"."level" DESC
            )
            FROM "products_to_categories"
            INNER JOIN "categories"
              ON "categories"."id" = "products_to_categories"."category_id"
            WHERE "products_to_categories"."product_id" = "products"."id"
          ),
          '[]'::json
        )
      `.as("categories"),
    })
    .from(productsTable)
    .where(whereClause);
};

const getCategoryIdsIncludingDescendants = async (
  categoryId: number,
): Promise<number[]> => {
  const allCategories = await db
    .select({
      id: categoriesTable.id,
      parentId: categoriesTable.parentId,
    })
    .from(categoriesTable);

  const ids = new Set<number>([categoryId]);
  let changed = true;

  while (changed) {
    changed = false;
    for (const category of allCategories) {
      if (
        category.parentId != null &&
        ids.has(category.parentId) &&
        !ids.has(category.id)
      ) {
        ids.add(category.id);
        changed = true;
      }
    }
  }

  return [...ids];
};

const resolveCategoryIds = async (query: Record<string, string>) => {
  let categoryId: number | undefined;

  if (query.categoryId) {
    const parsed = +query.categoryId;
    if (Number.isNaN(parsed)) return null;
    categoryId = parsed;
  } else if (query.categorySlug) {
    const [category] = await db
      .select({ id: categoriesTable.id })
      .from(categoriesTable)
      .where(eq(categoriesTable.slug, query.categorySlug))
      .limit(1);

    if (!category) {
      throw new HTTPException(404, { message: "Category not found." });
    }
    categoryId = category.id;
  }

  if (categoryId == null) return null;
  return getCategoryIdsIncludingDescendants(categoryId);
};

const resolveBrandId = async (query: Record<string, string>) => {
  if (query.brandId) {
    const parsed = +query.brandId;
    return Number.isNaN(parsed) ? null : parsed;
  }

  if (query.brand) {
    const [brand] = await db
      .select({ id: brandsTable.id })
      .from(brandsTable)
      .where(eq(brandsTable.slug, query.brand))
      .limit(1);

    if (!brand) {
      throw new HTTPException(404, { message: "Brand not found." });
    }
    return brand.id;
  }

  return null;
};

const buildProductFilterConditions = async (
  query: Record<string, string>,
  { onlyActive = false }: { onlyActive?: boolean } = {},
): Promise<SQL[]> => {
  const conditions: SQL[] = [];

  if (onlyActive) {
    conditions.push(eq(productsTable.isActive, true));
  }

  const categoryIds = await resolveCategoryIds(query);
  if (categoryIds) {
    conditions.push(buildCategoryMembershipCondition(categoryIds));
  }

  const brandId = await resolveBrandId(query);
  if (brandId != null) {
    conditions.push(eq(productsTable.brandId, brandId));
  }

  if (query.minPrice && !Number.isNaN(+query.minPrice)) {
    conditions.push(gte(productsTable.price, +query.minPrice));
  }

  if (query.maxPrice && !Number.isNaN(+query.maxPrice)) {
    conditions.push(lte(productsTable.price, +query.maxPrice));
  }

  const badgeId = query.badgeId || query.badge;
  if (badgeId && !Number.isNaN(+badgeId)) {
    conditions.push(
      exists(
        db
          .select({ id: badgesToProducts.id })
          .from(badgesToProducts)
          .where(
            and(
              eq(badgesToProducts.productId, productsTable.id),
              eq(badgesToProducts.badgeId, +badgeId),
            ),
          ),
      ),
    );
  }

  const searchTerm = (query.search || query.q)?.trim();
  if (searchTerm) {
    const pattern = `%${escapeIlikePattern(searchTerm)}%`;
    conditions.push(
      sql`(
        ${productsTable.prName} ILIKE ${pattern} ESCAPE '\\'
        OR ${productsTable.enName} ILIKE ${pattern} ESCAPE '\\'
      )`,
    );
  }

  return conditions;
};

const getSortOrder = (sort?: string) => {
  switch (sort) {
    case "price_asc":
      return asc(productsTable.price);
    case "price_desc":
      return desc(productsTable.price);
    case "newest":
      return desc(productsTable.createdAt);
    default:
      return asc(productsTable.id);
  }
};

const hydrateProductsByIds = async (ids: number[], onlyActive = false) => {
  if (ids.length === 0) return [];

  const whereClause = onlyActive
    ? and(inArray(productsTable.id, ids), eq(productsTable.isActive, true))!
    : inArray(productsTable.id, ids);

  const products = await getProductWithRelations(whereClause);
  const byId = new Map(products.map((product) => [product.id, product]));

  return ids
    .map((id) => byId.get(id))
    .filter((product): product is (typeof products)[number] => !!product);
};

const parseProductIds = (query: Record<string, string>): number[] | null => {
  if (!query.ids) return null;

  const seen = new Set<number>();
  const ids: number[] = [];

  for (const part of query.ids.split(",")) {
    const id = +part.trim();
    if (Number.isNaN(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }

  return ids;
};

export const getProducts = async (c: Context) => {
  const query = c.req.query();
  const isAdmin = c.req.path.includes("/admin");
  const requestedIds = parseProductIds(query);

  const load = async () => {
    if (requestedIds) {
      const ordered = await hydrateProductsByIds(requestedIds, !isAdmin);

      return builderFunc.paginatedResponseBuilder(
        ordered,
        "Products retrieved successfully.",
        ordered.length,
        1,
        false,
        true,
      );
    }

    const pagination = builderFunc.paginationBuilder(query);
    const searchTerm = (query.search || query.q)?.trim();

    if (searchTerm) {
      const categoryIds = await resolveCategoryIds(query);
      const brandId = await resolveBrandId(query);
      const badgeRaw = query.badgeId || query.badge;
      const limit = Math.min(pagination.limit, MEILI_MAX_HITS);

      const meili = await searchProductIds({
        q: searchTerm,
        offset: pagination.skip,
        limit,
        sort: query.sort,
        categoryIds: categoryIds ?? undefined,
        brandId,
        minPrice:
          query.minPrice && !Number.isNaN(+query.minPrice)
            ? +query.minPrice
            : undefined,
        maxPrice:
          query.maxPrice && !Number.isNaN(+query.maxPrice)
            ? +query.maxPrice
            : undefined,
        badgeId: badgeRaw && !Number.isNaN(+badgeRaw) ? +badgeRaw : undefined,
      });

      if (meili) {
        const products = await hydrateProductsByIds(meili.ids, !isAdmin);
        const hasMore = pagination.page * limit < meili.total;

        return builderFunc.paginatedResponseBuilder(
          products,
          "Products retrieved successfully.",
          meili.total,
          pagination.page,
          hasMore,
          true,
        );
      }
    }

    const conditions = await buildProductFilterConditions(query, {
      onlyActive: !isAdmin,
    });
    const whereClause = conditions.length > 0 ? and(...conditions)! : sql`1=1`;

    const products = await getProductWithRelations(whereClause)
      .limit(pagination.limit)
      .offset(pagination.skip)
      .orderBy(getSortOrder(query.sort));

    const allProductsCount =
      conditions.length > 0
        ? await db.$count(productsTable, whereClause)
        : await db.$count(productsTable);

    const hasMore = pagination.page * pagination.limit < allProductsCount;

    return builderFunc.paginatedResponseBuilder(
      products,
      "Products retrieved successfully.",
      allProductsCount,
      pagination.page,
      hasMore,
      true,
    );
  };

  if (isAdmin) {
    return c.json(await load());
  }

  const ver = await getProductsVersion();
  const key = productListKey(ver, hashQuery(query));
  return c.json(await cacheGetOrSet(key, load));
};

const SUGGEST_LIMIT = 8;

const emptySuggestions = () => ({
  products: [] as Awaited<ReturnType<typeof hydrateProductsByIds>>,
  brands: [] as Array<{
    id: number;
    name: string;
    engName: string;
    slug: string;
  }>,
  categories: [] as Array<{ id: number; name: string; slug: string }>,
});

const suggestionsFromProducts = async (
  products: Awaited<ReturnType<typeof hydrateProductsByIds>>,
) => {
  const brandIds: number[] = [];
  const categoryIds: number[] = [];
  const seenBrands = new Set<number>();
  const seenCategories = new Set<number>();

  for (const product of products) {
    if (product.brandId != null && !seenBrands.has(product.brandId)) {
      seenBrands.add(product.brandId);
      brandIds.push(product.brandId);
    }
    if (!seenCategories.has(product.categoryId)) {
      seenCategories.add(product.categoryId);
      categoryIds.push(product.categoryId);
    }
  }

  const [brandRows, categoryRows] = await Promise.all([
    brandIds.length
      ? db
          .select({
            id: brandsTable.id,
            name: brandsTable.name,
            engName: brandsTable.engName,
            slug: brandsTable.slug,
          })
          .from(brandsTable)
          .where(inArray(brandsTable.id, brandIds))
      : Promise.resolve([]),
    categoryIds.length
      ? db
          .select({
            id: categoriesTable.id,
            name: categoriesTable.name,
            slug: categoriesTable.slug,
          })
          .from(categoriesTable)
          .where(inArray(categoriesTable.id, categoryIds))
      : Promise.resolve([]),
  ]);

  const brandsById = new Map(brandRows.map((row) => [row.id, row]));
  const categoriesById = new Map(categoryRows.map((row) => [row.id, row]));

  return {
    products,
    brands: brandIds
      .map((id) => brandsById.get(id))
      .filter((row): row is (typeof brandRows)[number] => !!row),
    categories: categoryIds
      .map((id) => categoriesById.get(id))
      .filter((row): row is (typeof categoryRows)[number] => !!row),
  };
};

export const getProductSuggestions = async (c: Context) => {
  const searchTerm = (c.req.query("q") || c.req.query("search") || "").trim();

  if (!searchTerm) {
    return c.json({
      success: true,
      data: emptySuggestions(),
      message: "Suggestions retrieved successfully.",
    });
  }

  const meili = await searchProductIds({
    q: searchTerm,
    offset: 0,
    limit: SUGGEST_LIMIT,
  });

  let products: Awaited<ReturnType<typeof hydrateProductsByIds>>;

  if (meili) {
    products = await hydrateProductsByIds(meili.ids, true);
  } else {
    const pattern = `%${escapeIlikePattern(searchTerm)}%`;
    products = await getProductWithRelations(
      and(
        eq(productsTable.isActive, true),
        sql`(
          ${productsTable.prName} ILIKE ${pattern} ESCAPE '\\'
          OR ${productsTable.enName} ILIKE ${pattern} ESCAPE '\\'
        )`,
      )!,
    )
      .limit(SUGGEST_LIMIT)
      .orderBy(asc(productsTable.id));
  }

  const data = await suggestionsFromProducts(products);

  return c.json({
    success: true,
    data,
    message: "Suggestions retrieved successfully.",
  });
};

export const getProductFilters = async (c: Context) => {
  const query = c.req.query();

  const load = async () => {
    const categoryIds = await resolveCategoryIds(query);
    const scopeCondition = categoryIds
      ? and(
          eq(productsTable.isActive, true),
          buildCategoryMembershipCondition(categoryIds),
        )!
      : eq(productsTable.isActive, true);

    const [priceRange] = await db
      .select({
        minPrice: min(productsTable.price),
        maxPrice: max(productsTable.price),
      })
      .from(productsTable)
      .where(scopeCondition);

    const brands = await db
      .selectDistinct({
        id: brandsTable.id,
        name: brandsTable.name,
        engName: brandsTable.engName,
        slug: brandsTable.slug,
      })
      .from(brandsTable)
      .innerJoin(productsTable, eq(productsTable.brandId, brandsTable.id))
      .where(scopeCondition)
      .orderBy(asc(brandsTable.name));

    const badges = await db
      .selectDistinct({
        id: badgesTable.id,
        title: badgesTable.title,
        icon: badgesTable.icon,
      })
      .from(badgesTable)
      .innerJoin(badgesToProducts, eq(badgesToProducts.badgeId, badgesTable.id))
      .innerJoin(
        productsTable,
        eq(productsTable.id, badgesToProducts.productId),
      )
      .where(scopeCondition)
      .orderBy(asc(badgesTable.title));

    const categories = categoryIds
      ? await db
          .select({
            id: categoriesTable.id,
            name: categoriesTable.name,
            slug: categoriesTable.slug,
            level: categoriesTable.level,
            parentId: categoriesTable.parentId,
          })
          .from(categoriesTable)
          .where(inArray(categoriesTable.id, categoryIds))
          .orderBy(asc(categoriesTable.sortOrder))
      : await db
          .select({
            id: categoriesTable.id,
            name: categoriesTable.name,
            slug: categoriesTable.slug,
            level: categoriesTable.level,
            parentId: categoriesTable.parentId,
          })
          .from(categoriesTable)
          .where(eq(categoriesTable.isActive, true))
          .orderBy(asc(categoriesTable.sortOrder));

    return {
      success: true,
      data: {
        brands,
        badges,
        categories,
        priceRange: {
          minPrice: priceRange?.minPrice ?? 0,
          maxPrice: priceRange?.maxPrice ?? 0,
        },
      },
      message: "Product filters retrieved successfully.",
    };
  };

  const ver = await getProductsVersion();
  const key = productFiltersKey(ver, hashQuery(query));
  return c.json(await cacheGetOrSet(key, load));
};

export const getProduct = async (c: Context) => {
  const params = c.req.param();
  const slugOrId = params.slug ?? params.id;
  const isNumericId = /^\d+$/.test(slugOrId);
  const isAdmin = c.req.path.includes("/admin") || isNumericId;

  const whereClause = isNumericId
    ? eq(productsTable.id, +slugOrId)
    : eq(productsTable.slug, slugOrId);

  if (isAdmin) {
    const [product] = await getProductWithRelations(whereClause);
    if (!product) {
      return c.json({ success: false, message: "Product not found." }, 404);
    }
    return c.json({
      success: true,
      data: product,
      message: "Product retrieved successfully.",
    });
  }

  const key = productSlugKey(slugOrId);
  const cached = await cacheGet<unknown>(key);
  if (cached.hit) {
    return c.json({
      success: true,
      data: cached.value,
      message: "Product retrieved successfully.",
    });
  }

  const [product] = await getProductWithRelations(
    and(whereClause, eq(productsTable.isActive, true))!,
  );
  if (!product) {
    return c.json({ success: false, message: "Product not found." }, 404);
  }

  await cacheSet(key, product);
  return c.json({
    success: true,
    data: product,
    message: "Product retrieved successfully.",
  });
};

export const createProduct = async (c: Context) => {
  const {
    prName,
    enName,
    price,
    images,
    description,
    quantity,
    badges,
    weight,
    discount,
    categoryId,
    categoryIds,
    brandId,
    isActive,
  } = await c.req.json();

  const product = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(productsTable)
      .values({
        prName,
        enName,
        description,
        price,
        quantity,
        slug: slugify(enName),
        images,
        weight: weight ?? 0,
        discount: discount ?? 0,
        categoryId,
        brandId,
        isActive: isActive ?? true,
      })
      .returning();

    await tx.insert(productVariantsTable).values({
      productId: created.id,
      title: "Default",
      price,
      sellingPrice: computeSellingPrice(price, discount),
      discountPercent: discount ?? 0,
      stock: quantity,
      weight: weight ?? 0,
      images,
      isDefault: true,
      isActive: isActive ?? true,
    });

    const uniqueCatIds = Array.from(
      new Set<number>([categoryId, ...(categoryIds ?? [])]),
    );
    await tx.insert(productsToCategoriesTable).values(
      uniqueCatIds.map((catId) => ({
        productId: created.id,
        categoryId: catId,
        isPrimary: catId === categoryId,
      })),
    );

    if (badges?.length > 0) {
      await tx.insert(badgesToProducts).values(
        badges.map((badgeId: number) => ({
          badgeId,
          productId: created.id,
        })),
      );
    }

    return created;
  });

  const [result] = await getProductWithRelations(
    eq(productsTable.id, product.id),
  );

  scheduleLowStockAlertSync([product.id]);
  if (product.isActive) {
    await upsertProductById(product.id);
  }
  await purgeProductWrite({
    slugs: [product.slug],
    categoryIds: [product.categoryId],
    brandIds: [product.brandId],
  });

  return c.json({
    success: true,
    data: result,
    message: "Product created successfully.",
  });
};

export const updateProduct = async (c: Context) => {
  const { id } = c.req.param();
  const body = await c.req.json();

  const {
    badges,
    prName,
    enName,
    price,
    images,
    description,
    quantity,
    weight,
    discount,
    categoryId,
    categoryIds,
    brandId,
    isActive,
  } = body;

  const { product, previous } = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(productsTable)
      .where(eq(productsTable.id, +id))
      .for("update");

    if (!locked) {
      throw new HTTPException(404, { message: "Product not found." });
    }

    const previous = {
      slug: locked.slug,
      categoryId: locked.categoryId,
      brandId: locked.brandId,
    };

    const updateData: Partial<typeof productsTable.$inferInsert> = {
      updatedAt: new Date(),
    };

    if (prName !== undefined) updateData.prName = prName;
    if (enName !== undefined) {
      updateData.enName = enName;
      updateData.slug = slugify(enName);
    }
    if (price !== undefined) updateData.price = price;
    if (description !== undefined) updateData.description = description;
    if (quantity !== undefined) {
      if (quantity < (locked.reservedQuantity ?? 0)) {
        throw new HTTPException(400, {
          message: "Quantity cannot be less than reserved stock",
        });
      }
      updateData.quantity = quantity;
    }
    if (weight !== undefined) updateData.weight = weight;
    if (discount !== undefined) updateData.discount = discount;
    if (categoryId !== undefined) updateData.categoryId = categoryId;
    if (brandId !== undefined) updateData.brandId = brandId;
    if (images !== undefined) updateData.images = images;
    if (isActive !== undefined) updateData.isActive = isActive;

    const [updated] = await tx
      .update(productsTable)
      .set(updateData)
      .where(eq(productsTable.id, +id))
      .returning();

    if (!updated) {
      throw new HTTPException(404, { message: "Product not found." });
    }

    if (badges !== undefined) {
      await tx
        .delete(badgesToProducts)
        .where(eq(badgesToProducts.productId, +id));

      if (badges.length > 0) {
        await tx.insert(badgesToProducts).values(
          badges.map((badgeId: number) => ({
            badgeId,
            productId: +id,
          })),
        );
      }
    }

    if (categoryId !== undefined || categoryIds !== undefined) {
      const primaryCatId = categoryId ?? updated.categoryId;
      const extraCatIds: number[] =
        categoryIds !== undefined
          ? categoryIds
          : (
              await tx
                .select({ categoryId: productsToCategoriesTable.categoryId })
                .from(productsToCategoriesTable)
                .where(eq(productsToCategoriesTable.productId, +id))
            ).map((row) => row.categoryId);

      const uniqueCatIds = Array.from(
        new Set<number>([primaryCatId, ...extraCatIds]),
      );
      await tx
        .delete(productsToCategoriesTable)
        .where(eq(productsToCategoriesTable.productId, +id));
      await tx.insert(productsToCategoriesTable).values(
        uniqueCatIds.map((catId) => ({
          productId: +id,
          categoryId: catId,
          isPrimary: catId === primaryCatId,
        })),
      );
    }

    if (
      price !== undefined ||
      discount !== undefined ||
      quantity !== undefined ||
      weight !== undefined ||
      images !== undefined ||
      isActive !== undefined
    ) {
      await tx
        .update(productVariantsTable)
        .set({
          price: updated.price,
          sellingPrice: computeSellingPrice(updated.price, updated.discount),
          discountPercent: updated.discount ?? 0,
          stock: updated.quantity,
          weight: updated.weight ?? 0,
          images: updated.images,
          isActive: updated.isActive,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(productVariantsTable.productId, +id),
            eq(productVariantsTable.isDefault, true),
          ),
        );
    }

    return { product: updated, previous };
  });

  const [result] = await getProductWithRelations(
    eq(productsTable.id, product.id),
  );

  if (quantity !== undefined) {
    scheduleLowStockAlertSync([product.id]);
  }
  if (product.isActive) {
    await upsertProductById(product.id);
  } else {
    await deleteProductDocument(product.id);
  }
  await purgeProductWrite({
    slugs: [previous.slug, product.slug],
    categoryIds: [previous.categoryId, product.categoryId],
    brandIds: [previous.brandId, product.brandId],
  });

  return c.json({
    success: true,
    data: result,
    message: "Product updated successfully.",
  });
};

export const deleteProduct = async (c: Context) => {
  const { id } = c.req.param();

  try {
    const deletedProduct = await db
      .delete(productsTable)
      .where(eq(productsTable.id, +id))
      .returning();

    if (deletedProduct.length === 0) {
      return c.json(
        {
          success: false,
          message: "Product not found.",
        },
        404,
      );
    }

    const deleted = deletedProduct[0];
    await deleteProductDocument(deleted.id);
    await purgeProductWrite({
      slugs: [deleted.slug],
      categoryIds: [deleted.categoryId],
      brandIds: [deleted.brandId],
    });

    return c.json({
      success: true,
      message: "Product deleted successfully.",
    });
  } catch (error) {
    getLogger(c).error({ err: error, productId: +id }, "product_delete_failed");
    return c.json(
      {
        success: false,
        message: "Error occurred while deleting product.",
        error: error instanceof Error ? error.message : "Unknown error",
      },
      500,
    );
  }
};
