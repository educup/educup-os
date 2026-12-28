CREATE TABLE "support_draft_usage" (
	"org_id" uuid NOT NULL,
	"day" date NOT NULL,
	"calls" integer NOT NULL,
	"nano_usd" bigint NOT NULL,
	CONSTRAINT "support_draft_usage_org_id_day_pk" PRIMARY KEY("org_id","day")
);
--> statement-breakpoint
ALTER TABLE "support_draft_usage" ADD CONSTRAINT "support_draft_usage_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_pending_suggestions" ON "support_work" USING btree ("created_at") WHERE "support_work"."kind"='suggestion' and "support_work"."data"->>'state'='queued';