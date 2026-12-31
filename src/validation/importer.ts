import { z } from "zod";

export const triggerImportRunSchema = z.object({
  sourceKey: z.string().min(1).max(64),
  mode: z.enum(["full", "price_stock", "categories_only"]),
});

export const updateImportSourceSchema = z.object({
  name: z.string().min(1).max(128).optional(),
  baseUrl: z.string().url().optional(),
  isActive: z.boolean().optional(),
  markupToman: z.number().int().min(0).optional(),
  currencyUnit: z.enum(["toman", "rial"]).optional(),
  config: z.object({
    perPage: z.number().int().min(1).max(100).optional(),
    concurrency: z.number().int().min(1).max(10).optional(),
    requestTimeoutMs: z.number().int().min(1000).max(120000).optional(),
    skipCategoryIds: z.array(z.string()).optional(),
    excludeBackorders: z.boolean().optional(),
    stripBrandMentions: z.array(z.string()).optional(),
    priceStockCron: z.string().min(1).optional(),
    fullSyncCron: z.string().min(1).optional(),
    mapping: z.record(z.string()).optional(),
  }).optional(),
});
