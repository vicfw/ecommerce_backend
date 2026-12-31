import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../db";
import { importQuarantineTable } from "../../db/schema/importer";
import { productsTable } from "../../db/schema/products";
import { productsToCategoriesTable } from "../../db/schema/productsToCategories";
import { productVariantsTable } from "../../db/schema/productVariants";
import { logger } from "../../lib/logger";
import { deleteProductDocument, upsertProductById } from "../../search";
import { purgeCatalogForProductIds } from "../../utils/inventory";
import type {
  NormalizedPriceStock,
  NormalizedProduct,
  SourceContext,
} from "../types";
import { alertMassDeactivationBlocked } from "../alerts";
import { computeCustomerPricing } from "../utils";
import { syncImagesBatch } from "./imageSync";
import type { CategoryMapEntry } from "./taxonomySync";

const UNLIMITED_FALLBACK_QTY = 99;
const PRICE_SPIKE_MAX_RATIO = 5;
const PRICE_SPIKE_MIN_RATIO = 0.2;
const MASS_DEACTIVATE_THRESHOLD = 0.3;

export type ProductSyncStats = {
  created: number;
  updated: number;
  skipped: number;
  deactivated: number;
  quarantined: number;
  touchedProductIds: number[];
};

const emptyStats = (): ProductSyncStats => ({
  created: 0,
  updated: 0,
  skipped: 0,
  deactivated: 0,
  quarantined: 0,
  touchedProductIds: [],
});

const recordQuarantine = async (params: {
  runId?: number | null;
  sourceKey: string;
  externalId: string;
  reason: string;
  details: string;
  rawPayload: unknown;
}) => {
  const rawRecord =
    params.rawPayload && typeof params.rawPayload === "object" && !Array.isArray(params.rawPayload)
      ? (params.rawPayload as Record<string, unknown>)
      : { payload: params.rawPayload ?? null };
  await db.insert(importQuarantineTable).values({
    runId: params.runId ?? null,
    sourceKey: params.sourceKey,
    externalId: params.externalId,
    reason: params.reason,
    details: params.details,
    rawRecord,
  });
};

const isPriceSpike = (
  oldSourceSale: number | null | undefined,
  newSourceSale: number,
): boolean => {
  if (!oldSourceSale || oldSourceSale <= 0) return false;
  const ratio = newSourceSale / oldSourceSale;
  return ratio >= PRICE_SPIKE_MAX_RATIO || ratio <= PRICE_SPIKE_MIN_RATIO;
};

const pickPrimaryAndAllCategories = (
  categoryExternalIds: string[],
  categoryMap: Map<string, CategoryMapEntry>,
): { primaryId: number; allIds: number[] } | null => {
  const resolved: CategoryMapEntry[] = [];
  const seen = new Set<number>();
  for (const extId of categoryExternalIds) {
    const entry = categoryMap.get(extId);
    if (entry && !seen.has(entry.id)) {
      seen.add(entry.id);
      resolved.push(entry);
    }
  }
  if (resolved.length === 0) return null;
  resolved.sort((a, b) => b.level - a.level || a.id - b.id);
  return { primaryId: resolved[0].id, allIds: resolved.map((entry) => entry.id) };
};

export const syncProductBatch = async (params: {
  ctx: SourceContext;
  products: NormalizedProduct[];
  categoryMap: Map<string, CategoryMapEntry>;
  brandMap: Map<string, number>;
  runId?: number | null;
}): Promise<ProductSyncStats> => {
  const { ctx, products, categoryMap, brandMap, runId } = params;
  const stats = emptyStats();

  for (const item of products) {
    const [existing] = await db
      .select()
      .from(productsTable)
      .where(and(eq(productsTable.sourceKey, ctx.sourceKey), eq(productsTable.externalId, item.externalId)))
      .limit(1);

    if (!item.isInStock) {
      if (!existing) {
        stats.skipped++;
        continue;
      }
      if (!existing.isActive) {
        stats.skipped++;
        continue;
      }
      await db.transaction(async (tx) => {
        await tx.update(productsTable).set({
          isActive: false,
          quantity: existing.reservedQuantity,
          lastSyncedAt: new Date(),
          updatedAt: new Date(),
        }).where(eq(productsTable.id, existing.id));
        await tx.update(productVariantsTable).set({
          isActive: false,
          stock: 0,
          updatedAt: new Date(),
        }).where(eq(productVariantsTable.productId, existing.id));
      });
      await deleteProductDocument(existing.id);
      stats.deactivated++;
      stats.touchedProductIds.push(existing.id);
      continue;
    }

    const catResult = pickPrimaryAndAllCategories(item.categoryExternalIds, categoryMap);
    if (!catResult) {
      await recordQuarantine({ runId, sourceKey: ctx.sourceKey, externalId: item.externalId,
        reason: "missing_category", details: `No mapped category for externalIds: ${item.categoryExternalIds.join(",")}`,
        rawPayload: item.rawPayload });
      stats.quarantined++;
      continue;
    }

    const defaultVariant = item.variants.find((variant) => variant.isDefault) ?? item.variants[0];
    if (!defaultVariant) {
      await recordQuarantine({ runId, sourceKey: ctx.sourceKey, externalId: item.externalId,
        reason: "missing_variant", details: "Normalized product contained zero variants", rawPayload: item.rawPayload });
      stats.quarantined++;
      continue;
    }

    const pricing = computeCustomerPricing({
      sourceRegularPrice: defaultVariant.sourceRegularPrice,
      sourceSalePrice: defaultVariant.sourceSalePrice,
      markupToman: ctx.markupToman,
      currencyUnit: ctx.currencyUnit,
    });
    if (!pricing.valid) {
      await recordQuarantine({ runId, sourceKey: ctx.sourceKey, externalId: item.externalId,
        reason: pricing.reason, details: `Regular=${defaultVariant.sourceRegularPrice}, Sale=${defaultVariant.sourceSalePrice}`,
        rawPayload: item.rawPayload });
      stats.quarantined++;
      continue;
    }

    if (existing) {
      const [existingVar] = await db.select().from(productVariantsTable).where(and(
        eq(productVariantsTable.sourceKey, ctx.sourceKey),
        eq(productVariantsTable.externalId, defaultVariant.externalId),
      )).limit(1);
      if (isPriceSpike(existingVar?.sourceSalePrice, pricing.sourceSalePrice)) {
        await recordQuarantine({ runId, sourceKey: ctx.sourceKey, externalId: item.externalId,
          reason: "price_spike_guard", details: `Old source price=${existingVar?.sourceSalePrice}, New=${pricing.sourceSalePrice}`,
          rawPayload: item.rawPayload });
        stats.quarantined++;
        continue;
      }
    }

    const uploadedImages = await syncImagesBatch(ctx.sourceKey, item.images, "products",
      typeof ctx.config.concurrency === "number" ? ctx.config.concurrency : 3);
    const brandId = item.brandExternalId ? (brandMap.get(item.brandExternalId) ?? null) : null;
    const reserved = existing?.reservedQuantity ?? 0;
    const productQuantity = defaultVariant.isUnlimitedStock
      ? Math.max(reserved, UNLIMITED_FALLBACK_QTY)
      : Math.max(reserved, defaultVariant.stock);
    const now = new Date();

    const savedProductId = await db.transaction(async (tx) => {
      let productId: number;
      if (existing) {
        await tx.update(productsTable).set({
          prName: item.prName, enName: item.enName, description: item.description,
          price: pricing.price, discount: pricing.discountPercent, weight: item.weight,
          quantity: productQuantity, images: uploadedImages.length > 0 ? uploadedImages : existing.images,
          categoryId: catResult.primaryId, brandId, isActive: true, sourceUrl: item.sourceUrl,
          lastSyncedAt: now, updatedAt: now,
        }).where(eq(productsTable.id, existing.id));
        productId = existing.id;
      } else {
        const [inserted] = await tx.insert(productsTable).values({
          prName: item.prName, enName: item.enName, slug: item.slug,
          description: item.description, price: pricing.price, discount: pricing.discountPercent,
          weight: item.weight, quantity: productQuantity, images: uploadedImages,
          categoryId: catResult.primaryId, brandId, isActive: true,
          sourceKey: ctx.sourceKey, externalId: item.externalId, sourceUrl: item.sourceUrl,
          lastSyncedAt: now,
        }).returning({ id: productsTable.id });
        productId = inserted.id;
      }

      await tx.insert(productVariantsTable).values({
        productId, sourceKey: ctx.sourceKey, externalId: defaultVariant.externalId,
        title: defaultVariant.title, sku: defaultVariant.sku, barcode: defaultVariant.barcode,
        options: defaultVariant.options, price: pricing.price, sellingPrice: pricing.sellingPrice,
        discountPercent: pricing.discountPercent, sourcePrice: pricing.sourceRegularPrice,
        sourceSalePrice: pricing.sourceSalePrice, stock: defaultVariant.stock,
        isUnlimitedStock: defaultVariant.isUnlimitedStock, weight: defaultVariant.weight,
        images: uploadedImages, isDefault: true, isActive: true, updatedAt: now,
      }).onConflictDoUpdate({
        target: [productVariantsTable.sourceKey, productVariantsTable.externalId],
        set: {
          productId, title: defaultVariant.title, sku: defaultVariant.sku, barcode: defaultVariant.barcode,
          options: defaultVariant.options, price: pricing.price, sellingPrice: pricing.sellingPrice,
          discountPercent: pricing.discountPercent, sourcePrice: pricing.sourceRegularPrice,
          sourceSalePrice: pricing.sourceSalePrice, stock: defaultVariant.stock,
          isUnlimitedStock: defaultVariant.isUnlimitedStock, weight: defaultVariant.weight,
          ...(uploadedImages.length > 0 ? { images: uploadedImages } : {}),
          isDefault: true, isActive: true, updatedAt: now,
        },
      });

      await tx.delete(productsToCategoriesTable).where(eq(productsToCategoriesTable.productId, productId));
      await tx.insert(productsToCategoriesTable).values(catResult.allIds.map((categoryId) => ({
        productId, categoryId, isPrimary: categoryId === catResult.primaryId,
      })));
      return productId;
    });

    await upsertProductById(savedProductId);
    stats.touchedProductIds.push(savedProductId);
    if (existing) stats.updated++;
    else stats.created++;
  }

  if (stats.touchedProductIds.length > 0) await purgeCatalogForProductIds(stats.touchedProductIds);
  return stats;
};

/** Fast price and stock sync across previously imported products. */
export const applyPriceStockSnapshot = async (params: {
  ctx: SourceContext;
  items: NormalizedPriceStock[];
  runId?: number | null;
}): Promise<ProductSyncStats> => {
  const { ctx, items, runId } = params;
  const stats = emptyStats();
  const existingProducts = await db.select().from(productsTable).where(eq(productsTable.sourceKey, ctx.sourceKey));
  if (existingProducts.length === 0) return stats;

  const byExternalId = new Map(existingProducts.filter((product) => product.externalId)
    .map((product) => [product.externalId!, product]));
  const existingVariants = await db.select().from(productVariantsTable)
    .where(eq(productVariantsTable.sourceKey, ctx.sourceKey));
  const variantByExternalId = new Map(existingVariants.filter((variant) => variant.externalId)
    .map((variant) => [variant.externalId!, variant]));
  const seenExternalIds = new Set<string>();
  const toDeactivate = new Map<number, (typeof existingProducts)[number]>();
  const now = new Date();

  for (const item of items) {
    seenExternalIds.add(item.externalId);
    const product = byExternalId.get(item.externalId);
    if (!product) { stats.skipped++; continue; }
    if (!item.isInStock) {
      if (product.isActive) toDeactivate.set(product.id, product);
      else stats.skipped++;
      continue;
    }
    const pricing = computeCustomerPricing({
      sourceRegularPrice: item.sourceRegularPrice, sourceSalePrice: item.sourceSalePrice,
      markupToman: ctx.markupToman, currencyUnit: ctx.currencyUnit,
    });
    if (!pricing.valid) {
      await recordQuarantine({ runId, sourceKey: ctx.sourceKey, externalId: item.externalId,
        reason: pricing.reason, details: `Price/stock sync zero price: ${item.sourceSalePrice}`, rawPayload: item.rawPayload });
      stats.quarantined++;
      continue;
    }
    const existingVar = variantByExternalId.get(item.variantExternalId);
    if (isPriceSpike(existingVar?.sourceSalePrice, pricing.sourceSalePrice)) {
      await recordQuarantine({ runId, sourceKey: ctx.sourceKey, externalId: item.externalId,
        reason: "price_spike_guard", details: `Old=${existingVar?.sourceSalePrice}, New=${pricing.sourceSalePrice}`,
        rawPayload: item.rawPayload });
      stats.quarantined++;
      continue;
    }
    const productQuantity = item.isUnlimitedStock
      ? Math.max(product.reservedQuantity, UNLIMITED_FALLBACK_QTY)
      : Math.max(product.reservedQuantity, item.stock);
    const changed = !product.isActive || product.price !== pricing.price ||
      (product.discount ?? 0) !== pricing.discountPercent || product.quantity !== productQuantity ||
      existingVar?.sellingPrice !== pricing.sellingPrice || existingVar?.stock !== item.stock;
    if (!changed) { stats.skipped++; continue; }

    await db.transaction(async (tx) => {
      await tx.update(productsTable).set({
        price: pricing.price, discount: pricing.discountPercent, quantity: productQuantity,
        isActive: true, lastSyncedAt: now, updatedAt: now,
      }).where(eq(productsTable.id, product.id));
      if (existingVar) {
        await tx.update(productVariantsTable).set({
          price: pricing.price, sellingPrice: pricing.sellingPrice,
          discountPercent: pricing.discountPercent, sourcePrice: pricing.sourceRegularPrice,
          sourceSalePrice: pricing.sourceSalePrice, stock: item.stock,
          isUnlimitedStock: item.isUnlimitedStock, isActive: true, updatedAt: now,
        }).where(eq(productVariantsTable.id, existingVar.id));
      }
    });
    await upsertProductById(product.id);
    stats.updated++;
    stats.touchedProductIds.push(product.id);
  }

  for (const product of existingProducts) {
    if (product.isActive && product.externalId && !seenExternalIds.has(product.externalId)) {
      toDeactivate.set(product.id, product);
    }
  }

  const deactivations = [...toDeactivate.values()];
  const activeCount = existingProducts.filter((product) => product.isActive).length;
  if (activeCount >= 20 && deactivations.length / activeCount > MASS_DEACTIVATE_THRESHOLD) {
    logger.error({ sourceKey: ctx.sourceKey, activeCount, wouldDeactivate: deactivations.length },
      "importer_mass_deactivation_blocked");
    alertMassDeactivationBlocked({
      sourceKey: ctx.sourceKey,
      runId,
      wouldDeactivate: deactivations.length,
      activeCount,
    });
    await recordQuarantine({ runId, sourceKey: ctx.sourceKey, externalId: "mass-deactivation-guard",
      reason: "mass_deactivation_blocked",
      details: `Blocked deactivating ${deactivations.length}/${activeCount} active products`,
      rawPayload: { ids: deactivations.map((product) => product.externalId) } });
    stats.quarantined++;
  } else if (deactivations.length > 0) {
    const ids = deactivations.map((product) => product.id);
    await db.transaction(async (tx) => {
      for (const product of deactivations) {
        await tx.update(productsTable).set({
          isActive: false, quantity: product.reservedQuantity, lastSyncedAt: now, updatedAt: now,
        }).where(eq(productsTable.id, product.id));
      }
      await tx.update(productVariantsTable).set({ isActive: false, stock: 0, updatedAt: now })
        .where(inArray(productVariantsTable.productId, ids));
    });
    for (const id of ids) {
      await deleteProductDocument(id);
      stats.touchedProductIds.push(id);
    }
    stats.deactivated += ids.length;
  }

  if (stats.touchedProductIds.length > 0) await purgeCatalogForProductIds(stats.touchedProductIds);
  return stats;
};
