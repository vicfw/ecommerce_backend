CREATE TABLE IF NOT EXISTS "import_sources" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"key" varchar(64) NOT NULL UNIQUE,
	"name" varchar(255) NOT NULL,
	"base_url" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"markup_toman" integer DEFAULT 0 NOT NULL,
	"currency_unit" varchar(32) DEFAULT 'toman' NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"field_mapping" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"schema_fingerprint" varchar(128),
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "import_runs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"source_key" varchar(64) NOT NULL REFERENCES "import_sources"("key") ON DELETE cascade,
	"status" varchar(32) DEFAULT 'queued' NOT NULL,
	"started_at" timestamp,
	"finished_at" timestamp,
	"products_seen" integer DEFAULT 0 NOT NULL,
	"products_imported" integer DEFAULT 0 NOT NULL,
	"products_updated" integer DEFAULT 0 NOT NULL,
	"products_skipped" integer DEFAULT 0 NOT NULL,
	"products_failed" integer DEFAULT 0 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "import_jobs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"source_key" varchar(64) NOT NULL REFERENCES "import_sources"("key") ON DELETE cascade,
	"run_id" integer REFERENCES "import_runs"("id") ON DELETE cascade,
	"type" varchar(64) NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" varchar(32) DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"run_after" timestamp DEFAULT now() NOT NULL,
	"locked_until" timestamp,
	"locked_by" varchar(128),
	"last_error" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "import_images" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"source_key" varchar(64) NOT NULL REFERENCES "import_sources"("key") ON DELETE cascade,
	"source_url" text NOT NULL,
	"status" varchar(32) DEFAULT 'pending' NOT NULL,
	"cloudinary_url" text,
	"cloudinary_public_id" text,
	"content_type" varchar(128),
	"byte_size" integer,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "import_quarantine" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"source_key" varchar(64) NOT NULL REFERENCES "import_sources"("key") ON DELETE cascade,
	"run_id" integer REFERENCES "import_runs"("id") ON DELETE set null,
	"external_id" varchar(128),
	"reason" varchar(128) NOT NULL,
	"details" text,
	"raw_record" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"resolved_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "import_runs_one_active_per_source_uq" ON "import_runs" ("source_key") WHERE "status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "import_runs_source_created_idx" ON "import_runs" ("source_key", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "import_jobs_queue_idx" ON "import_jobs" ("status", "run_after", "locked_until");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "import_jobs_source_idx" ON "import_jobs" ("source_key", "status");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "import_images_source_url_uq" ON "import_images" ("source_key", "source_url");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "import_images_status_idx" ON "import_images" ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "import_quarantine_source_created_idx" ON "import_quarantine" ("source_key", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "import_quarantine_external_id_idx" ON "import_quarantine" ("source_key", "external_id");--> statement-breakpoint
ALTER TABLE "import_runs" ADD COLUMN IF NOT EXISTS "mode" varchar(32) DEFAULT 'full' NOT NULL;--> statement-breakpoint
ALTER TABLE "import_runs" ADD COLUMN IF NOT EXISTS "triggered_by" varchar(32) DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "import_runs" ADD COLUMN IF NOT EXISTS "total_items" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "import_runs" ADD COLUMN IF NOT EXISTS "processed_items" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "import_runs" ADD COLUMN IF NOT EXISTS "created_items" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "import_runs" ADD COLUMN IF NOT EXISTS "updated_items" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "import_runs" ADD COLUMN IF NOT EXISTS "skipped_items" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "import_runs" ADD COLUMN IF NOT EXISTS "failed_items" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "import_runs" ADD COLUMN IF NOT EXISTS "deactivated_items" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "import_runs" ADD COLUMN IF NOT EXISTS "quarantined_items" integer DEFAULT 0 NOT NULL;
