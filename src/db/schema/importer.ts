import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";

export type ImportRunMode = "full" | "price_stock" | "categories_only";
export type ImportJobType = "sync_categories" | "sync_brands" | "sync_product_page" | "reconcile_stock";

export const importSourcesTable = pgTable("import_sources", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  key: varchar("key", { length: 64 }).notNull().unique(),
  name: varchar("name", { length: 255 }).notNull(),
  baseUrl: text("base_url").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  markupToman: integer("markup_toman").notNull().default(0),
  currencyUnit: varchar("currency_unit", { length: 32 }).notNull().default("toman"),
  config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
  fieldMapping: jsonb("field_mapping").$type<Record<string, unknown>>().notNull().default({}),
  schemaFingerprint: varchar("schema_fingerprint", { length: 128 }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const importRunsTable = pgTable(
  "import_runs",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    sourceKey: varchar("source_key", { length: 64 }).notNull().references(() => importSourcesTable.key, { onDelete: "cascade" }),
    mode: varchar("mode", { length: 32 }).notNull().default("full"),
    triggeredBy: varchar("triggered_by", { length: 32 }).notNull().default("manual"),
    status: varchar("status", { length: 32 }).notNull().default("queued"),
    startedAt: timestamp("started_at"),
    finishedAt: timestamp("finished_at"),
    productsSeen: integer("products_seen").notNull().default(0),
    productsImported: integer("products_imported").notNull().default(0),
    productsUpdated: integer("products_updated").notNull().default(0),
    productsSkipped: integer("products_skipped").notNull().default(0),
    productsFailed: integer("products_failed").notNull().default(0),
    totalItems: integer("total_items").notNull().default(0),
    processedItems: integer("processed_items").notNull().default(0),
    createdItems: integer("created_items").notNull().default(0),
    updatedItems: integer("updated_items").notNull().default(0),
    skippedItems: integer("skipped_items").notNull().default(0),
    failedItems: integer("failed_items").notNull().default(0),
    deactivatedItems: integer("deactivated_items").notNull().default(0),
    quarantinedItems: integer("quarantined_items").notNull().default(0),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    error: text("error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    oneActiveRunPerSource: uniqueIndex("import_runs_one_active_per_source_uq")
      .on(t.sourceKey)
      .where(sql`${t.status} in ('queued', 'running')`),
    sourceCreatedIdx: index("import_runs_source_created_idx").on(t.sourceKey, t.createdAt),
  }),
);

export const importJobsTable = pgTable(
  "import_jobs",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    sourceKey: varchar("source_key", { length: 64 }).notNull().references(() => importSourcesTable.key, { onDelete: "cascade" }),
    runId: integer("run_id").references(() => importRunsTable.id, { onDelete: "cascade" }),
    jobType: varchar("type", { length: 64 }).notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    status: varchar("status", { length: 32 }).notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    runAfter: timestamp("run_after").notNull().defaultNow(),
    lockedUntil: timestamp("locked_until"),
    lockedBy: varchar("locked_by", { length: 128 }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    queueIdx: index("import_jobs_queue_idx").on(t.status, t.runAfter, t.lockedUntil),
    sourceIdx: index("import_jobs_source_idx").on(t.sourceKey, t.status),
  }),
);

export const importImagesTable = pgTable(
  "import_images",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    sourceKey: varchar("source_key", { length: 64 }).notNull().references(() => importSourcesTable.key, { onDelete: "cascade" }),
    sourceUrl: text("source_url").notNull(),
    status: varchar("status", { length: 32 }).notNull().default("pending"),
    cloudinaryUrl: text("cloudinary_url"),
    cloudinaryPublicId: text("cloudinary_public_id"),
    contentType: varchar("content_type", { length: 128 }),
    byteSize: integer("byte_size"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    sourceUrlUq: uniqueIndex("import_images_source_url_uq").on(t.sourceKey, t.sourceUrl),
    statusIdx: index("import_images_status_idx").on(t.status),
  }),
);

export const importQuarantineTable = pgTable(
  "import_quarantine",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    sourceKey: varchar("source_key", { length: 64 }).notNull().references(() => importSourcesTable.key, { onDelete: "cascade" }),
    runId: integer("run_id").references(() => importRunsTable.id, { onDelete: "set null" }),
    externalId: varchar("external_id", { length: 128 }),
    reason: varchar("reason", { length: 128 }).notNull(),
    details: text("details"),
    rawRecord: jsonb("raw_record").$type<Record<string, unknown>>().notNull().default({}),
    resolvedAt: timestamp("resolved_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    sourceCreatedIdx: index("import_quarantine_source_created_idx").on(t.sourceKey, t.createdAt),
    externalIdIdx: index("import_quarantine_external_id_idx").on(t.sourceKey, t.externalId),
  }),
);
