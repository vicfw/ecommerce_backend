import { z } from "zod";
import type {
  NormalizedBrand,
  NormalizedCategory,
  NormalizedPriceStock,
  NormalizedProduct,
  PageResult,
  SourceContext,
  SourceProvider,
} from "../types";
import {
  buildAsciiSlug,
  computeSchemaFingerprint,
  decodeHtmlEntities,
  encodeImageUrl,
  sanitizeProductHtml,
} from "../utils";

const wcCategorySchema = z.object({
  id: z.number().int(),
  name: z.string(),
  slug: z.string(),
  description: z.string().optional().default(""),
  parent: z.number().int().optional().default(0),
  image: z.object({ src: z.string() }).nullable().optional(),
});

const wcBrandSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  slug: z.string(),
  image: z.object({ src: z.string() }).nullable().optional(),
});

const wcPricesSchema = z.object({
  price: z.string().optional().default("0"),
  regular_price: z.string().optional().default("0"),
  sale_price: z.string().optional().default("0"),
  currency_minor_unit: z.number().int().optional().default(0),
});

const wcExtensionsSchema = z
  .object({
    gtm4wp: z
      .object({
        item: z.object({ stocklevel: z.number().nullable().optional() }).optional(),
      })
      .optional(),
  })
  .optional();

const wcProductSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  slug: z.string().optional().default(""),
  type: z.string().optional().default("simple"),
  permalink: z.string().optional().default(""),
  sku: z.string().optional().default(""),
  global_unique_id: z.string().optional().default(""),
  short_description: z.string().optional().default(""),
  description: z.string().optional().default(""),
  prices: wcPricesSchema,
  images: z.array(z.object({ src: z.string() })).optional().default([]),
  categories: z.array(z.object({ id: z.number().int() })).optional().default([]),
  brands: z.array(z.object({ id: z.number().int() })).optional().default([]),
  is_in_stock: z.boolean().optional().default(false),
  is_on_backorder: z.boolean().optional().default(false),
  is_purchasable: z.boolean().optional().default(false),
  weight: z.string().optional().default(""),
  extensions: wcExtensionsSchema,
});

const wcPriceStockSchema = z.object({
  id: z.number().int(),
  prices: wcPricesSchema,
  is_in_stock: z.boolean().optional().default(false),
  is_on_backorder: z.boolean().optional().default(false),
  is_purchasable: z.boolean().optional().default(false),
  extensions: wcExtensionsSchema,
});

const fetchJson = async <T>(
  url: string,
  timeoutMs: number,
): Promise<{ data: T; headers: { get(name: string): string | null } }> => {
  const res = await fetch(url, {
    headers: { Accept: "application/json", "Accept-Encoding": "gzip, deflate" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Zooclick API ${res.status} on ${url}`);
  return { data: (await res.json()) as T, headers: res.headers };
};

const parseNumericPrice = (raw: string, minorUnit: number): number => {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 0;
  return minorUnit > 0 ? Math.round(n / 10 ** minorUnit) : Math.round(n);
};

const parseStockInfo = (
  isInStock: boolean,
  isOnBackorder: boolean,
  stocklevel: number | null | undefined,
  excludeBackorders: boolean,
) => {
  const effectivelyInStock = isInStock && (!excludeBackorders || !isOnBackorder);
  if (!effectivelyInStock) {
    return { isInStock: false, stock: 0, isUnlimitedStock: false };
  }
  if (typeof stocklevel === "number" && Number.isFinite(stocklevel) && stocklevel >= 0) {
    return { isInStock: stocklevel > 0, stock: stocklevel, isUnlimitedStock: false };
  }
  // Zooclick hides exact counts on some products; 9999 is only a cart limit.
  return { isInStock: true, stock: 0, isUnlimitedStock: true };
};

const splitBilingualBrand = (rawName: string, fallbackSlug: string) => {
  const clean = decodeHtmlEntities(rawName);
  const parts = clean.split("|").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2) {
    const latin = parts.find((p) => /[A-Za-z]/.test(p));
    const persian = parts.find((p) => !/^[A-Za-z0-9\s.&'-]+$/.test(p));
    return { name: persian ?? clean, engName: latin ?? fallbackSlug };
  }
  return { name: clean, engName: /[A-Za-z]/.test(clean) ? clean : fallbackSlug };
};

const slugToTitle = (slug: string, fallback: string): string => {
  if (/^(product|category|brand)-\d+$/.test(slug)) return fallback;
  return slug
    .replace(/-\d+$/, "")
    .split("-")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
};

const hostFromBaseUrl = (baseUrl: string): string => {
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return "zooclick.ir";
  }
};

export const zooclickProvider: SourceProvider = {
  key: "zooclick",

  async fetchCategories(ctx: SourceContext): Promise<NormalizedCategory[]> {
    const timeoutMs = Number(ctx.config.requestTimeoutMs) || 25000;
    const skipIds = new Set((ctx.config.skipCategoryIds as string[] | undefined) ?? ["19"]);
    const { data } = await fetchJson<unknown[]>(`${ctx.baseUrl}/products/categories`, timeoutMs);
    const results: NormalizedCategory[] = [];
    for (const raw of data) {
      const parsed = wcCategorySchema.safeParse(raw);
      if (!parsed.success) continue;
      const c = parsed.data;
      const externalId = String(c.id);
      if (skipIds.has(externalId)) continue;
      results.push({
        externalId,
        parentExternalId: c.parent > 0 ? String(c.parent) : null,
        name: decodeHtmlEntities(c.name),
        slug: buildAsciiSlug(c.slug, "category", externalId, false),
        description: c.description.trim() || null,
        image: c.image?.src ? encodeImageUrl(c.image.src) : null,
      });
    }
    return results;
  },

  async fetchBrands(ctx: SourceContext): Promise<NormalizedBrand[]> {
    const timeoutMs = Number(ctx.config.requestTimeoutMs) || 25000;
    const { data } = await fetchJson<unknown[]>(`${ctx.baseUrl}/products/brands`, timeoutMs);
    const results: NormalizedBrand[] = [];
    for (const raw of data) {
      const parsed = wcBrandSchema.safeParse(raw);
      if (!parsed.success) continue;
      const b = parsed.data;
      const externalId = String(b.id);
      const slug = buildAsciiSlug(b.slug, "brand", externalId, false);
      const { name, engName } = splitBilingualBrand(b.name, slug);
      results.push({ externalId, name, engName, slug, logoUrl: b.image?.src ? encodeImageUrl(b.image.src) : null });
    }
    return results;
  },

  async fetchProductPage(ctx: SourceContext, page: number): Promise<PageResult<NormalizedProduct>> {
    const perPage = Number(ctx.config.perPage) || 100;
    const timeoutMs = Number(ctx.config.requestTimeoutMs) || 25000;
    const excludeBackorders = (ctx.config.excludeBackorders as boolean | undefined) ?? true;
    const skipCatIds = new Set((ctx.config.skipCategoryIds as string[] | undefined) ?? ["19"]);
    const supplierHost = hostFromBaseUrl(ctx.baseUrl);
    const stripMentions = (ctx.config.stripBrandMentions as string[] | undefined) ?? ["zooclick", "زوکلیک", "زو کلیک"];
    const url = `${ctx.baseUrl}/products?per_page=${perPage}&page=${page}&orderby=id&order=asc`;
    const { data, headers } = await fetchJson<unknown[]>(url, timeoutMs);
    const totalItems = Number(headers.get("x-wp-total") ?? data.length) || 0;
    const totalPages = Number(headers.get("x-wp-totalpages") ?? 1) || 1;
    const schemaFingerprint = computeSchemaFingerprint(data[0]);
    const items: NormalizedProduct[] = [];
    const quarantined: PageResult<NormalizedProduct>["quarantined"] = [];
    for (const raw of data) {
      const parsed = wcProductSchema.safeParse(raw);
      if (!parsed.success) {
        const maybeId = raw && typeof raw === "object" && "id" in raw ? String((raw as { id: unknown }).id) : `page-${page}-unknown`;
        quarantined.push({ externalId: maybeId, reason: "zod_validation_failed", details: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "), rawPayload: raw });
        continue;
      }
      const p = parsed.data;
      const externalId = String(p.id);
      const prName = decodeHtmlEntities(p.name);
      const slug = buildAsciiSlug(p.slug, "product", externalId, true);
      const enName = slugToTitle(slug, prName);
      const minorUnit = p.prices.currency_minor_unit;
      const sourceSalePrice = parseNumericPrice(p.prices.price, minorUnit);
      const sourceRegularPrice = parseNumericPrice(p.prices.regular_price || p.prices.price, minorUnit);
      const stockInfo = parseStockInfo(p.is_in_stock, p.is_on_backorder, p.extensions?.gtm4wp?.item?.stocklevel, excludeBackorders);
      const combinedHtml = [p.short_description, p.description].filter((s) => s?.trim()).join("\n");
      const description = sanitizeProductHtml(combinedHtml, stripMentions, [supplierHost]);
      const images = p.images.map((img) => encodeImageUrl(img.src));
      const weightNum = Number(p.weight);
      const weight = Number.isFinite(weightNum) && weightNum > 0 ? weightNum : 0;
      const categoryExternalIds = p.categories.map((c) => String(c.id)).filter((id) => !skipCatIds.has(id));
      items.push({
        externalId, prName, enName, slug, description, sourceUrl: p.permalink, weight, images,
        categoryExternalIds, brandExternalId: p.brands[0] ? String(p.brands[0].id) : null,
        isInStock: stockInfo.isInStock, isBackorder: p.is_on_backorder,
        variants: [{
          externalId: `product-${externalId}`, title: "Default", sku: p.sku.trim() || null,
          barcode: p.global_unique_id.trim() || null, options: {}, sourceRegularPrice, sourceSalePrice,
          stock: stockInfo.stock, isUnlimitedStock: stockInfo.isUnlimitedStock,
          isInStock: stockInfo.isInStock, weight, images, isDefault: true,
        }],
        rawPayload: raw,
      });
    }
    return { items, quarantined, page, totalPages, totalItems, schemaFingerprint };
  },

  async fetchPriceStockPage(ctx: SourceContext, page: number): Promise<PageResult<NormalizedPriceStock>> {
    const perPage = Number(ctx.config.perPage) || 100;
    const timeoutMs = Number(ctx.config.requestTimeoutMs) || 25000;
    const excludeBackorders = (ctx.config.excludeBackorders as boolean | undefined) ?? true;
    const fields = "id,type,is_in_stock,is_on_backorder,is_purchasable,on_sale,prices,extensions";
    const url = `${ctx.baseUrl}/products?per_page=${perPage}&page=${page}&orderby=id&order=asc&_fields=${fields}`;
    const { data, headers } = await fetchJson<unknown[]>(url, timeoutMs);
    const totalItems = Number(headers.get("x-wp-total") ?? data.length) || 0;
    const totalPages = Number(headers.get("x-wp-totalpages") ?? 1) || 1;
    const schemaFingerprint = computeSchemaFingerprint(data[0]);
    const items: NormalizedPriceStock[] = [];
    const quarantined: PageResult<NormalizedPriceStock>["quarantined"] = [];
    for (const raw of data) {
      const parsed = wcPriceStockSchema.safeParse(raw);
      if (!parsed.success) {
        const maybeId = raw && typeof raw === "object" && "id" in raw ? String((raw as { id: unknown }).id) : `price-page-${page}-unknown`;
        quarantined.push({ externalId: maybeId, reason: "zod_validation_failed", details: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "), rawPayload: raw });
        continue;
      }
      const p = parsed.data;
      const externalId = String(p.id);
      const minorUnit = p.prices.currency_minor_unit;
      const sourceSalePrice = parseNumericPrice(p.prices.price, minorUnit);
      const sourceRegularPrice = parseNumericPrice(p.prices.regular_price || p.prices.price, minorUnit);
      const stockInfo = parseStockInfo(p.is_in_stock, p.is_on_backorder, p.extensions?.gtm4wp?.item?.stocklevel, excludeBackorders);
      items.push({
        externalId, variantExternalId: `product-${externalId}`, sourceRegularPrice, sourceSalePrice,
        stock: stockInfo.stock, isUnlimitedStock: stockInfo.isUnlimitedStock,
        isInStock: stockInfo.isInStock, isBackorder: p.is_on_backorder, rawPayload: raw,
      });
    }
    return { items, quarantined, page, totalPages, totalItems, schemaFingerprint };
  },
};
