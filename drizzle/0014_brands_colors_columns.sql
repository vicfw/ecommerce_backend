ALTER TABLE "colors" ADD COLUMN IF NOT EXISTS "logo_url" text;--> statement-breakpoint
ALTER TABLE "colors" ADD COLUMN IF NOT EXISTS "source_key" varchar(64);--> statement-breakpoint
ALTER TABLE "colors" ADD COLUMN IF NOT EXISTS "external_id" varchar(128);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "brands_source_external_uq" ON "colors" USING btree ("source_key","external_id");