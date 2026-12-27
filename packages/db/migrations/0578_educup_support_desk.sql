CREATE TABLE "support_challenges" (
	"hash" text PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"purpose" text NOT NULL,
	"data" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "support_credentials" (
	"org_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"sender_id" text NOT NULL,
	"credential" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_credentials_org_id_connection_id_kind_user_id_pk" PRIMARY KEY("org_id","connection_id","kind","user_id")
);
--> statement-breakpoint
CREATE TABLE "support_installations" (
	"org_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"app_id" text NOT NULL,
	"label" text NOT NULL,
	"region" text NOT NULL,
	"installed_by" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"directory" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"last_success" timestamp with time zone,
	"next_attempt" timestamp with time zone,
	"failures" integer DEFAULT 0 NOT NULL,
	"lease" uuid,
	"lease_until" timestamp with time zone,
	"error_code" text,
	"retention_days" integer DEFAULT 30 NOT NULL,
	"watermark" timestamp with time zone,
	"window_end" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_installations_org_id_connection_id_pk" PRIMARY KEY("org_id","connection_id")
);
--> statement-breakpoint
CREATE TABLE "support_links" (
	"org_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"kind" text NOT NULL,
	"target_id" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_links_org_id_connection_id_external_id_kind_target_id_pk" PRIMARY KEY("org_id","connection_id","external_id","kind","target_id")
);
--> statement-breakpoint
CREATE TABLE "support_operations" (
	"org_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"sender_id" text NOT NULL,
	"external_id" text NOT NULL,
	"action" text NOT NULL,
	"fingerprint" text NOT NULL,
	"state" text NOT NULL,
	"observed_version" integer NOT NULL,
	"provider_id" text,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_operations_org_id_connection_id_id_pk" PRIMARY KEY("org_id","connection_id","id")
);
--> statement-breakpoint
CREATE TABLE "support_panels" (
	"org_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"connector_id" uuid NOT NULL,
	"name" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"configuration" jsonb NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_panels_org_id_connection_id_id_pk" PRIMARY KEY("org_id","connection_id","id")
);
--> statement-breakpoint
CREATE TABLE "support_receipts" (
	"org_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"subject" text NOT NULL,
	"external_id" text NOT NULL,
	"topic" text NOT NULL,
	"emitted_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"due_at" timestamp with time zone DEFAULT now(),
	"state" text DEFAULT 'queued' NOT NULL,
	"error_code" text,
	CONSTRAINT "support_receipts_org_id_connection_id_event_id_pk" PRIMARY KEY("org_id","connection_id","event_id")
);
--> statement-breakpoint
CREATE TABLE "support_records" (
	"org_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"external_id" text NOT NULL,
	"data" jsonb NOT NULL,
	"search" text DEFAULT '' NOT NULL,
	"source_version" text NOT NULL,
	"inspect_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"deleted" boolean DEFAULT false NOT NULL,
	CONSTRAINT "support_records_org_id_connection_id_kind_external_id_pk" PRIMARY KEY("org_id","connection_id","kind","external_id")
);
--> statement-breakpoint
CREATE TABLE "support_work" (
	"org_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"external_id" text NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"data" jsonb NOT NULL,
	"shared" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	CONSTRAINT "support_work_org_id_connection_id_user_id_external_id_kind_key_pk" PRIMARY KEY("org_id","connection_id","user_id","external_id","kind","key")
);
--> statement-breakpoint
ALTER TABLE "support_challenges" ADD CONSTRAINT "support_challenges_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_challenges" ADD CONSTRAINT "support_challenges_org_id_user_id_organization_members_org_id_user_id_fk" FOREIGN KEY ("org_id","user_id") REFERENCES "public"."organization_members"("org_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_credentials" ADD CONSTRAINT "support_credentials_org_id_connection_id_support_accounts_org_id_connection_id_fk" FOREIGN KEY ("org_id","connection_id") REFERENCES "public"."support_accounts"("org_id","connection_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_credentials" ADD CONSTRAINT "support_credentials_org_id_user_id_organization_members_org_id_user_id_fk" FOREIGN KEY ("org_id","user_id") REFERENCES "public"."organization_members"("org_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_installations" ADD CONSTRAINT "support_installations_org_id_connection_id_support_accounts_org_id_connection_id_fk" FOREIGN KEY ("org_id","connection_id") REFERENCES "public"."support_accounts"("org_id","connection_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_links" ADD CONSTRAINT "support_links_org_id_connection_id_support_accounts_org_id_connection_id_fk" FOREIGN KEY ("org_id","connection_id") REFERENCES "public"."support_accounts"("org_id","connection_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_operations" ADD CONSTRAINT "support_operations_org_id_connection_id_support_accounts_org_id_connection_id_fk" FOREIGN KEY ("org_id","connection_id") REFERENCES "public"."support_accounts"("org_id","connection_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_panels" ADD CONSTRAINT "support_panels_org_id_connection_id_support_accounts_org_id_connection_id_fk" FOREIGN KEY ("org_id","connection_id") REFERENCES "public"."support_accounts"("org_id","connection_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_receipts" ADD CONSTRAINT "support_receipts_org_id_connection_id_support_accounts_org_id_connection_id_fk" FOREIGN KEY ("org_id","connection_id") REFERENCES "public"."support_accounts"("org_id","connection_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_records" ADD CONSTRAINT "support_records_org_id_connection_id_support_accounts_org_id_connection_id_fk" FOREIGN KEY ("org_id","connection_id") REFERENCES "public"."support_accounts"("org_id","connection_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_work" ADD CONSTRAINT "support_work_org_id_connection_id_support_accounts_org_id_connection_id_fk" FOREIGN KEY ("org_id","connection_id") REFERENCES "public"."support_accounts"("org_id","connection_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_work" ADD CONSTRAINT "support_work_org_id_user_id_organization_members_org_id_user_id_fk" FOREIGN KEY ("org_id","user_id") REFERENCES "public"."organization_members"("org_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_challenge_expiry" ON "support_challenges" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "support_installation_workspace" ON "support_installations" USING btree ("org_id","region","app_id");--> statement-breakpoint
CREATE INDEX "support_sync_due" ON "support_installations" USING btree ("next_attempt","lease_until");--> statement-breakpoint
CREATE INDEX "support_by_target" ON "support_links" USING btree ("org_id","connection_id","kind","target_id");--> statement-breakpoint
CREATE INDEX "support_operation_case" ON "support_operations" USING btree ("org_id","connection_id","external_id","created_at");--> statement-breakpoint
CREATE INDEX "support_operation_digest" ON "support_operations" USING btree ("org_id","connection_id","fingerprint");--> statement-breakpoint
CREATE UNIQUE INDEX "support_placement" ON "support_panels" USING btree ("org_id","connection_id","name");--> statement-breakpoint
CREATE INDEX "support_receipts_due" ON "support_receipts" USING btree ("state","due_at");--> statement-breakpoint
CREATE INDEX "support_expiry" ON "support_records" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "support_by_case" ON "support_work" USING btree ("org_id","connection_id","external_id","kind","created_at");--> statement-breakpoint
CREATE INDEX "support_work_expiry" ON "support_work" USING btree ("expires_at");