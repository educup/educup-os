CREATE TABLE "support_search_pages" (
	"org_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"external_id" text NOT NULL,
	"page" integer NOT NULL,
	"messages" text NOT NULL,
	"notes" text NOT NULL,
	CONSTRAINT "support_search_pages_org_id_connection_id_kind_external_id_page_pk" PRIMARY KEY("org_id","connection_id","kind","external_id","page")
);
--> statement-breakpoint
ALTER TABLE "support_records" ADD COLUMN "search_page" integer;--> statement-breakpoint
ALTER TABLE "support_conversations" ADD COLUMN "owner_id" text;--> statement-breakpoint
ALTER TABLE "support_conversations" ADD COLUMN "owner_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "support_conversations" ADD COLUMN "service_clock" jsonb;--> statement-breakpoint
ALTER TABLE "support_conversations" ADD COLUMN "resolution_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "support_conversations" ADD COLUMN "resolution_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "support_search_pages" ADD CONSTRAINT "support_search_pages_org_id_connection_id_kind_external_id_support_records_org_id_connection_id_kind_external_id_fk" FOREIGN KEY ("org_id","connection_id","kind","external_id") REFERENCES "public"."support_records"("org_id","connection_id","kind","external_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_load" ON "support_conversations" USING btree ("org_id","connection_id","owner_id","state");