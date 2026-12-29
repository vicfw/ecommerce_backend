import { relations } from "drizzle-orm";
import {
  boolean,
  doublePrecision,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import { badgesToProducts } from "./badgesToProducts";
import { categoriesTable } from "./categories";
import { brandsTable } from "./brands";
import { commentsTable } from "./comments";
import { productVariantsTable } from "./productVariants";
import { productsToCategoriesTable } from "./productsToCategories";

export const productsTable = pgTable(
  "products",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    prName: varchar("pr_name", { length: 255 }).default("محصول 1"),
    enName: varchar("en_name", { length: 255 }).default("product 1"),
    slug: varchar("slug", { length: 255 }).default("1-product-1"),
    price: doublePrecision("price").notNull(),
    discount: doublePrecision("discount").default(0),
    weight: doublePrecision("weight").default(0),
    description: text("description"),
    quantity: integer("quantity").notNull(),
    reservedQuantity: integer("reserved_quantity").notNull().default(0),
    lowStockNotified: boolean("low_stock_notified").notNull().default(false),
    images: text("images").array(),
    point: integer("point").default(0),
    categoryId: integer().notNull(),
    brandId: integer(),

    // Soft-deactivation & supplier tracking
    isActive: boolean("is_active").notNull().default(true),
    sourceKey: varchar("source_key", { length: 64 }),
    externalId: varchar("external_id", { length: 128 }),
    sourceUrl: text("source_url"),
    lastSyncedAt: timestamp("last_synced_at"),

    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (t) => ({
    sourceExternalUq: uniqueIndex("products_source_external_uq").on(
      t.sourceKey,
      t.externalId,
    ),
  }),
);

export const productsRelations = relations(productsTable, ({ many, one }) => ({
  badgesToProducts: many(badgesToProducts),
  category: one(categoriesTable, {
    fields: [productsTable.categoryId],
    references: [categoriesTable.id],
  }),
  productsToCategories: many(productsToCategoriesTable),
  variants: many(productVariantsTable),
  brand: one(brandsTable, {
    fields: [productsTable.brandId],
    references: [brandsTable.id],
  }),
  comments: many(commentsTable),
}));
