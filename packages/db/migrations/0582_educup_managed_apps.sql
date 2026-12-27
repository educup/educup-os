CREATE TABLE "studio_apps" (
	"org_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"owner_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"category" text NOT NULL,
	"template" text NOT NULL,
	"audience" text NOT NULL,
	"backend" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"grants" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"review" boolean DEFAULT true NOT NULL,
	"automatic" boolean DEFAULT false NOT NULL,
	"budget_cents" integer DEFAULT 0 NOT NULL,
	"head" text NOT NULL,
	"release_id" uuid,
	"transfer" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "studio_apps_org_id_app_id_pk" PRIMARY KEY("org_id","app_id")
);
--> statement-breakpoint
CREATE TABLE "studio_commits" (
	"org_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"sha" text NOT NULL,
	"parent" text,
	"merged_from" text,
	"draft_id" uuid,
	"actor_id" text NOT NULL,
	"message" text NOT NULL,
	"files" jsonb NOT NULL,
	"git_sha" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "studio_commits_org_id_app_id_sha_pk" PRIMARY KEY("org_id","app_id","sha")
);
--> statement-breakpoint
CREATE TABLE "studio_credentials" (
	"org_id" uuid NOT NULL,
	"app_id" uuid,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"hash" text NOT NULL,
	"resource" text NOT NULL,
	"kind" text NOT NULL,
	"owner_id" text NOT NULL,
	"name" text NOT NULL,
	"rights" jsonb NOT NULL,
	"binding" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "studio_credentials_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "studio_credentials_hash_unique" UNIQUE("hash")
);
--> statement-breakpoint
CREATE TABLE "studio_domains" (
	"org_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"hostname" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"status" text NOT NULL,
	"challenge" text NOT NULL,
	"target" text NOT NULL,
	"provider_id" text,
	"last_checked" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_drafts" (
	"org_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"owner_id" text NOT NULL,
	"agent_id" text,
	"title" text NOT NULL,
	"branch" text NOT NULL,
	"head" text NOT NULL,
	"base" text NOT NULL,
	"state" text NOT NULL,
	"reviews" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"conflicts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"shared_with" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"runtime" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "studio_drafts_org_id_app_id_id_pk" PRIMARY KEY("org_id","app_id","id")
);
--> statement-breakpoint
CREATE TABLE "studio_jobs" (
	"org_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" text NOT NULL,
	"kind" text NOT NULL,
	"environment" text NOT NULL,
	"state" text NOT NULL,
	"request_key" text NOT NULL,
	"fingerprint" text NOT NULL,
	"request" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"approved_by" text,
	"provider_id" text,
	"estimated_cents" integer DEFAULT 0 NOT NULL,
	"spent_cents" integer,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease" uuid,
	"lease_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "studio_jobs_org_id_app_id_id_pk" PRIMARY KEY("org_id","app_id","id")
);
--> statement-breakpoint
CREATE TABLE "studio_policies" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"members_create" boolean DEFAULT false NOT NULL,
	"app_limit" integer DEFAULT 50 NOT NULL,
	"budget_cents" integer DEFAULT 0 NOT NULL,
	"review" boolean DEFAULT true NOT NULL,
	"automatic" boolean DEFAULT false NOT NULL,
	"installation_id" text,
	"repository_owner" text,
	"region" text DEFAULT 'auto' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_preferences" (
	"org_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"favorite" boolean DEFAULT false NOT NULL,
	"pinned" boolean DEFAULT false NOT NULL,
	"opened_at" timestamp with time zone,
	CONSTRAINT "studio_preferences_org_id_user_id_app_id_pk" PRIMARY KEY("org_id","user_id","app_id")
);
--> statement-breakpoint
CREATE TABLE "studio_receipts" (
	"org_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" text NOT NULL,
	"client_id" text NOT NULL,
	"request_key" text NOT NULL,
	"operation" text NOT NULL,
	"fingerprint" text NOT NULL,
	"release_id" uuid,
	"status" text NOT NULL,
	"args" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"approved_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "studio_receipts_org_id_app_id_id_pk" PRIMARY KEY("org_id","app_id","id")
);
--> statement-breakpoint
CREATE TABLE "studio_records" (
	"org_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"collection" text NOT NULL,
	"id" uuid NOT NULL,
	"owner_id" text NOT NULL,
	"team_id" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"fields" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "studio_records_org_id_app_id_environment_collection_id_pk" PRIMARY KEY("org_id","app_id","environment","collection","id")
);
--> statement-breakpoint
CREATE TABLE "studio_releases" (
	"org_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"sha" text NOT NULL,
	"previous" uuid,
	"restored" uuid,
	"actor_id" text NOT NULL,
	"environment" text NOT NULL,
	"provider_id" text,
	"receipt" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "studio_releases_org_id_app_id_id_pk" PRIMARY KEY("org_id","app_id","id")
);
--> statement-breakpoint
CREATE TABLE "studio_secrets" (
	"org_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"name" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"encrypted" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "studio_secrets_org_id_app_id_environment_name_pk" PRIMARY KEY("org_id","app_id","environment","name")
);
--> statement-breakpoint
CREATE TABLE "studio_versions" (
	"org_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"sha" text NOT NULL,
	"actor_id" text NOT NULL,
	"digest" text NOT NULL,
	"artifact" text NOT NULL,
	"manifest" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"checks" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"migration_hashes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"provider_version" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "studio_versions_org_id_app_id_sha_pk" PRIMARY KEY("org_id","app_id","sha")
);
--> statement-breakpoint
ALTER TABLE "studio_apps" ADD CONSTRAINT "studio_apps_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_commits" ADD CONSTRAINT "studio_commits_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_commits" ADD CONSTRAINT "studio_commits_org_id_app_id_studio_apps_org_id_app_id_fk" FOREIGN KEY ("org_id","app_id") REFERENCES "public"."studio_apps"("org_id","app_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_credentials" ADD CONSTRAINT "studio_credentials_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_domains" ADD CONSTRAINT "studio_domains_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_domains" ADD CONSTRAINT "studio_domains_org_id_app_id_studio_apps_org_id_app_id_fk" FOREIGN KEY ("org_id","app_id") REFERENCES "public"."studio_apps"("org_id","app_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_drafts" ADD CONSTRAINT "studio_drafts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_drafts" ADD CONSTRAINT "studio_drafts_org_id_app_id_studio_apps_org_id_app_id_fk" FOREIGN KEY ("org_id","app_id") REFERENCES "public"."studio_apps"("org_id","app_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_jobs" ADD CONSTRAINT "studio_jobs_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_jobs" ADD CONSTRAINT "studio_jobs_org_id_app_id_studio_apps_org_id_app_id_fk" FOREIGN KEY ("org_id","app_id") REFERENCES "public"."studio_apps"("org_id","app_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_policies" ADD CONSTRAINT "studio_policies_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_preferences" ADD CONSTRAINT "studio_preferences_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_receipts" ADD CONSTRAINT "studio_receipts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_receipts" ADD CONSTRAINT "studio_receipts_org_id_app_id_studio_apps_org_id_app_id_fk" FOREIGN KEY ("org_id","app_id") REFERENCES "public"."studio_apps"("org_id","app_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_records" ADD CONSTRAINT "studio_records_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_records" ADD CONSTRAINT "studio_records_org_id_app_id_studio_apps_org_id_app_id_fk" FOREIGN KEY ("org_id","app_id") REFERENCES "public"."studio_apps"("org_id","app_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_releases" ADD CONSTRAINT "studio_releases_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_releases" ADD CONSTRAINT "studio_releases_org_id_app_id_studio_apps_org_id_app_id_fk" FOREIGN KEY ("org_id","app_id") REFERENCES "public"."studio_apps"("org_id","app_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_secrets" ADD CONSTRAINT "studio_secrets_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_secrets" ADD CONSTRAINT "studio_secrets_org_id_app_id_studio_apps_org_id_app_id_fk" FOREIGN KEY ("org_id","app_id") REFERENCES "public"."studio_apps"("org_id","app_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_versions" ADD CONSTRAINT "studio_versions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_versions" ADD CONSTRAINT "studio_versions_org_id_app_id_studio_apps_org_id_app_id_fk" FOREIGN KEY ("org_id","app_id") REFERENCES "public"."studio_apps"("org_id","app_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "studio_app_global_id" ON "studio_apps" USING btree ("app_id");--> statement-breakpoint
CREATE INDEX "studio_owner" ON "studio_apps" USING btree ("org_id","owner_id");--> statement-breakpoint
CREATE INDEX "studio_history" ON "studio_commits" USING btree ("org_id","app_id","created_at");--> statement-breakpoint
CREATE INDEX "studio_credential_owner" ON "studio_credentials" USING btree ("org_id","owner_id","app_id");--> statement-breakpoint
CREATE INDEX "studio_domains_app" ON "studio_domains" USING btree ("org_id","app_id");--> statement-breakpoint
CREATE INDEX "studio_draft_owner" ON "studio_drafts" USING btree ("org_id","app_id","owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "studio_job_retry" ON "studio_jobs" USING btree ("org_id","app_id","actor_id","request_key");--> statement-breakpoint
CREATE INDEX "studio_work" ON "studio_jobs" USING btree ("state","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "studio_receipt_retry" ON "studio_receipts" USING btree ("org_id","app_id","actor_id","client_id","request_key");--> statement-breakpoint
CREATE INDEX "studio_data_owner" ON "studio_records" USING btree ("org_id","app_id","environment","owner_id");--> statement-breakpoint
CREATE INDEX "studio_activation" ON "studio_releases" USING btree ("org_id","app_id","environment","created_at");