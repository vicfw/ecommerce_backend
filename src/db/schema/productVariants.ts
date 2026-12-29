import { relations } from "drizzle-orm";
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import { productsTable } from "./products";

export const productVariantsTable = pgTable(
  "product_variants",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    productId: integer("product_id")
      .notNull()
      .references(() => productsTable.id, { onDelete: "cascade" }),

    // Supplier identity (null for manual variants)
    sourceKey: varchar("source_key", { length: 64 }),
    externalId: varchar("external_id", { length: 128 }),

    // Variant display & attributes
    title: varchar("title", { length: 255 }).notNull().default("Default"),
    sku: varchar("sku", { length: 128 }),
    barcode: varchar("barcode", { length: 128 }),
    options: jsonb("options")
      .$type<Record<string, string>>()
      .notNull()
      .default({}),

    // Customer-facing prices (Toman, markup already included)
    price: doublePrecision("price").notNull(),
    sellingPrice: doublePrecision("selling_price").notNull(),
    discountPercent: doublePrecision("discount_percent").notNull().default(0),

    // Raw supplier prices (Toman) for drift checks & price-sync audit
    sourcePrice: doublePrecision("source_price"),
    sourceSalePrice: doublePrecision("source_sale_price"),

    // Stock
    stock: integer("stock").notNull().default(0),
    reservedQuantity: integer("reserved_quantity").notNull().default(0),
    isUnlimitedStock: boolean("is_unlimited_stock").notNull().default(false),

    weight: doublePrecision("weight").default(0),
    images: text("images").array(),
    isDefault: boolean("is_default").notNull().default(false),
    isActive: boolean("is_active").notNull().default(true),

    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    sourceExternalUq: uniqueIndex("product_variants_source_external_uq").on(
      t.sourceKey,
      t.externalId,
    ),
    productIdIdx: index("product_variants_product_id_idx").on(t.productId),
  }),
);

export const productVariantsRelations = relations(
  productVariantsTable,
  ({ one }) => ({
    product: one(productsTable, {
      fields: [productVariantsTable.productId],
      references: [productsTable.id],
    }),
  }),
);
