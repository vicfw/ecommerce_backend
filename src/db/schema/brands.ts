import { relations } from "drizzle-orm";
import {
  integer,
  pgTable,
  text,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import { productsTable } from "./products";

export const brandsTable = pgTable(
  "colors",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    name: text("name").notNull(),
    engName: text("eng_name").notNull(),
    slug: text("slug").notNull(),
    logoUrl: text("logo_url"),
    sourceKey: varchar("source_key", { length: 64 }),
    externalId: varchar("external_id", { length: 128 }),
  },
  (t) => ({
    sourceExternalUq: uniqueIndex("brands_source_external_uq").on(
      t.sourceKey,
      t.externalId,
    ),
  }),
);

export const brandsRelations = relations(brandsTable, ({ many }) => ({
  product: many(productsTable),
}));
