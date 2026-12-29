import { relations } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  pgTable,
  primaryKey,
} from "drizzle-orm/pg-core";
import { productsTable } from "./products";
import { categoriesTable } from "./categories";

export const productsToCategoriesTable = pgTable(
  "products_to_categories",
  {
    productId: integer("product_id")
      .notNull()
      .references(() => productsTable.id, { onDelete: "cascade" }),
    categoryId: integer("category_id")
      .notNull()
      .references(() => categoriesTable.id, { onDelete: "cascade" }),
    isPrimary: boolean("is_primary").notNull().default(false),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.productId, t.categoryId] }),
    categoryIdx: index("products_to_categories_category_id_idx").on(
      t.categoryId,
    ),
  }),
);

export const productsToCategoriesRelations = relations(
  productsToCategoriesTable,
  ({ one }) => ({
    product: one(productsTable, {
      fields: [productsToCategoriesTable.productId],
      references: [productsTable.id],
    }),
    category: one(categoriesTable, {
      fields: [productsToCategoriesTable.categoryId],
      references: [categoriesTable.id],
    }),
  }),
);
