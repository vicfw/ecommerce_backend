import { relations } from "drizzle-orm";
import {
  integer,
  pgTable,
  text,
  boolean,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import { productsTable } from "./products";
import { productsToCategoriesTable } from "./productsToCategories";

export const MAX_CATEGORY_LEVEL = 4;

export const categoriesTable = pgTable(
  "categories",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    description: text("description"),

    // Parent category fields (only for top-level categories)
    isParent: boolean("is_parent").notNull().default(false),
    parentImage: text("parent_image"),
    parentBanner: text("parent_banner"),

    // Child/Subchild/Leaf fields
    image: text("image"),
    color: text("color"),
    icon: text("icon"),

    // Hierarchy fields
    parentId: integer("parent_id"),
    level: integer("level").notNull().default(1), // 1=parent, 2=child, 3=subchild, 4=leaf

    // Supplier identity
    sourceKey: varchar("source_key", { length: 64 }),
    externalId: varchar("external_id", { length: 128 }),

    // Common fields
    isActive: boolean("is_active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    sourceExternalUq: uniqueIndex("categories_source_external_uq").on(
      t.sourceKey,
      t.externalId,
    ),
  }),
);

export const categoriesRelations = relations(
  categoriesTable,
  ({ many, one }) => ({
    parent: one(categoriesTable, {
      fields: [categoriesTable.parentId],
      references: [categoriesTable.id],
      relationName: "parent_child",
    }),
    children: many(categoriesTable, {
      relationName: "parent_child",
    }),
    products: many(productsTable),
    productsToCategories: many(productsToCategoriesTable),
  }),
);
