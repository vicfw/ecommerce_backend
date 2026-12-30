ALTER TABLE "categories" ADD COLUMN IF NOT EXISTS "source_key" varchar(64);--> statement-breakpoint
ALTER TABLE "categories" ADD COLUMN IF NOT EXISTS "external_id" varchar(128);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "categories_source_external_uq" ON "categories" USING btree ("source_key","external_id");--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "source_key" varchar(64);--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "external_id" varchar(128);--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "source_url" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "last_synced_at" timestamp;--> statement-breakpoint
ALTER TABLE "products" DROP COLUMN IF EXISTS "defaultColorImage";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "products_source_external_uq" ON "products" USING btree ("source_key","external_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "product_variants" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "product_variants_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"product_id" integer NOT NULL,
	"source_key" varchar(64),
	"external_id" varchar(128),
	"title" varchar(255) DEFAULT 'Default' NOT NULL,
	"sku" varchar(128),
	"barcode" varchar(128),
	"options" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"price" double precision NOT NULL,
	"selling_price" double precision NOT NULL,
	"discount_percent" double precision DEFAULT 0 NOT NULL,
	"source_price" double precision,
	"source_sale_price" double precision,
	"stock" integer DEFAULT 0 NOT NULL,
	"reserved_quantity" integer DEFAULT 0 NOT NULL,
	"is_unlimited_stock" boolean DEFAULT false NOT NULL,
	"weight" double precision DEFAULT 0,
	"images" text[],
	"is_default" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "product_variants_source_external_uq" ON "product_variants" USING btree ("source_key","external_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "product_variants_product_id_idx" ON "product_variants" USING btree ("product_id");--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "products_to_categories" (
	"product_id" integer NOT NULL,
	"category_id" integer NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	CONSTRAINT "products_to_categories_product_id_category_id_pk" PRIMARY KEY("product_id","category_id")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "products_to_categories_category_id_idx" ON "products_to_categories" USING btree ("category_id");--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "products_to_categories" ADD CONSTRAINT "products_to_categories_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "products_to_categories" ADD CONSTRAINT "products_to_categories_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;