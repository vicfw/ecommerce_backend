import { eq, sql } from "drizzle-orm";
import { db } from "../db";
import { brandsTable } from "../db/schema/brands";
import { categoriesTable } from "../db/schema/categories";
import { importQuarantineTable, importRunsTable, importSourcesTable } from "../db/schema/importer";
import { logger } from "../lib/logger";
import { alertSchemaDrift } from "./alerts";
import { enqueueFollowupJobs, type ClaimedJob } from "./queue";
import { getProvider } from "./registry";
import { applyPriceStockSnapshot, syncProductBatch } from "./sync/productSync";
import { syncBrands, syncCategories, type CategoryMapEntry } from "./sync/taxonomySync";
import type { NormalizedPriceStock, SourceContext } from "./types";

const loadSourceContext = async (sourceKey: string): Promise<SourceContext> => {
  const [source] = await db.select().from(importSourcesTable)
    .where(eq(importSourcesTable.key, sourceKey)).limit(1);
  if (!source) throw new Error(`Import source "${sourceKey}" not found`);
  if (!source.enabled) throw new Error(`Import source "${sourceKey}" is disabled`);
  return {
    sourceKey: source.key, baseUrl: source.baseUrl, markupToman: source.markupToman,
    currencyUnit: source.currencyUnit === "rial" ? "rial" : "toman", config: source.config ?? {},
  };
};

const checkSchemaDrift = async (sourceKey: string, fingerprint: string | null) => {
  if (!fingerprint) return;
  const [source] = await db.select({ schemaFingerprint: importSourcesTable.schemaFingerprint })
    .from(importSourcesTable).where(eq(importSourcesTable.key, sourceKey)).limit(1);
  if (source?.schemaFingerprint && source.schemaFingerprint !== fingerprint) {
    logger.warn({ sourceKey, old: source.schemaFingerprint, next: fingerprint }, "importer_schema_fingerprint_changed");
    alertSchemaDrift({
      sourceKey,
      oldFingerprint: source.schemaFingerprint,
      newFingerprint: fingerprint,
    });
  }
  if (source?.schemaFingerprint !== fingerprint) {
    await db.update(importSourcesTable).set({ schemaFingerprint: fingerprint, updatedAt: new Date() })
      .where(eq(importSourcesTable.key, sourceKey));
  }
};

const loadTaxonomyMaps = async (sourceKey: string) => {
  const [cats, brands] = await Promise.all([
    db.select({ id: categoriesTable.id, level: categoriesTable.level, externalId: categoriesTable.externalId })
      .from(categoriesTable).where(eq(categoriesTable.sourceKey, sourceKey)),
    db.select({ id: brandsTable.id, externalId: brandsTable.externalId })
      .from(brandsTable).where(eq(brandsTable.sourceKey, sourceKey)),
  ]);
  const categoryMap = new Map<string, CategoryMapEntry>();
  for (const cat of cats) if (cat.externalId) categoryMap.set(cat.externalId, { id: cat.id, level: cat.level });
  const brandMap = new Map<string, number>();
  for (const brand of brands) if (brand.externalId) brandMap.set(brand.externalId, brand.id);
  return { categoryMap, brandMap };
};

export const executeImportJob = async (job: ClaimedJob) => {
  const ctx = await loadSourceContext(job.sourceKey);
  const provider = getProvider(job.sourceKey);

  if (job.jobType === "sync_categories") {
    const result = await syncCategories(ctx.sourceKey, await provider.fetchCategories(ctx));
    logger.info({ runId: job.runId, ...result }, "importer_categories_synced");
    if (job.payload.chainFullSync) await enqueueFollowupJobs(job.runId, job.sourceKey, [
      { jobType: "sync_brands", payload: { chainFullSync: true } },
    ]);
    return;
  }

  if (job.jobType === "sync_brands") {
    const result = await syncBrands(ctx.sourceKey, await provider.fetchBrands(ctx));
    logger.info({ runId: job.runId, ...result }, "importer_brands_synced");
    if (job.payload.chainFullSync) await enqueueFollowupJobs(job.runId, job.sourceKey, [
      { jobType: "sync_product_page", payload: { page: 1 } },
    ]);
    return;
  }

  if (job.jobType === "sync_product_page") {
    const page = Number(job.payload.page ?? 1);
    const result = await provider.fetchProductPage(ctx, page);
    await checkSchemaDrift(ctx.sourceKey, result.schemaFingerprint);
    if (page === 1) {
      await db.update(importRunsTable).set({ totalItems: result.totalItems })
        .where(eq(importRunsTable.id, job.runId));
      if (result.totalPages > 1) {
        await enqueueFollowupJobs(job.runId, job.sourceKey, Array.from(
          { length: result.totalPages - 1 }, (_, index) => ({
            jobType: "sync_product_page" as const, payload: { page: index + 2 },
          }),
        ));
      }
    }
    for (const q of result.quarantined) await db.insert(importQuarantineTable).values({
      runId: job.runId, sourceKey: ctx.sourceKey, externalId: q.externalId,
      reason: q.reason, details: q.details,
      rawRecord: q.rawPayload && typeof q.rawPayload === "object" && !Array.isArray(q.rawPayload)
        ? q.rawPayload as Record<string, unknown> : { payload: q.rawPayload ?? null },
    });
    const { categoryMap, brandMap } = await loadTaxonomyMaps(ctx.sourceKey);
    const stats = await syncProductBatch({ ctx, products: result.items, categoryMap, brandMap, runId: job.runId });
    await db.update(importRunsTable).set({
      processedItems: sql`${importRunsTable.processedItems} + ${result.items.length + result.quarantined.length}`,
      createdItems: sql`${importRunsTable.createdItems} + ${stats.created}`,
      updatedItems: sql`${importRunsTable.updatedItems} + ${stats.updated}`,
      skippedItems: sql`${importRunsTable.skippedItems} + ${stats.skipped}`,
      deactivatedItems: sql`${importRunsTable.deactivatedItems} + ${stats.deactivated}`,
      quarantinedItems: sql`${importRunsTable.quarantinedItems} + ${stats.quarantined + result.quarantined.length}`,
    }).where(eq(importRunsTable.id, job.runId));
    logger.info({ runId: job.runId, page, totalPages: result.totalPages, ...stats }, "importer_product_page_synced");
    return;
  }

  if (job.jobType === "reconcile_stock") {
    const first = await provider.fetchPriceStockPage(ctx, 1);
    await checkSchemaDrift(ctx.sourceKey, first.schemaFingerprint);
    const allItems: NormalizedPriceStock[] = [...first.items];
    let quarantinedCount = first.quarantined.length;
    for (let page = 2; page <= first.totalPages; page++) {
      const next = await provider.fetchPriceStockPage(ctx, page);
      await checkSchemaDrift(ctx.sourceKey, next.schemaFingerprint);
      allItems.push(...next.items);
      quarantinedCount += next.quarantined.length;
    }
    const stats = await applyPriceStockSnapshot({ ctx, items: allItems, runId: job.runId });
    await db.update(importRunsTable).set({
      totalItems: first.totalItems, processedItems: allItems.length,
      updatedItems: stats.updated, skippedItems: stats.skipped,
      deactivatedItems: stats.deactivated, quarantinedItems: quarantinedCount + stats.quarantined,
    }).where(eq(importRunsTable.id, job.runId));
    logger.info({ runId: job.runId, pages: first.totalPages, ...stats }, "importer_price_stock_reconciled");
  }
};
