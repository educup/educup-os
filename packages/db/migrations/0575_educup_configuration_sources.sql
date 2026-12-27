CREATE TABLE "configuration_bindings" (
	"org_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"preferences" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "configuration_bindings_source_id_agent_id_user_id_pk" PRIMARY KEY("source_id","agent_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "configuration_objects" (
	"org_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"digest" text NOT NULL,
	"bytes" integer NOT NULL,
	"storage_config_id" uuid,
	"blob_key" text NOT NULL,
	"metadata" jsonb NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "configuration_objects_source_id_digest_pk" PRIMARY KEY("source_id","digest")
);
--> statement-breakpoint
CREATE TABLE "configuration_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"base_revision" integer NOT NULL,
	"token_version" integer NOT NULL,
	"manifest_digest" text NOT NULL,
	"manifest" jsonb NOT NULL,
	"preview" jsonb NOT NULL,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"idempotency_hash" text,
	"applied_revision" integer,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "configuration_resources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"external_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"version" integer NOT NULL,
	"content_hash" text NOT NULL,
	"digest" text,
	"spec" jsonb NOT NULL,
	"requirements" jsonb NOT NULL,
	"retired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "configuration_resources_sourceId_kind_externalId_unique" UNIQUE("source_id","kind","external_id")
);
--> statement-breakpoint
CREATE TABLE "configuration_revisions" (
	"org_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"label" text NOT NULL,
	"digest" text NOT NULL,
	"resources" jsonb NOT NULL,
	"summary" jsonb NOT NULL,
	"actor_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "configuration_revisions_source_id_revision_pk" PRIMARY KEY("source_id","revision")
);
--> statement-breakpoint
CREATE TABLE "configuration_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"owner_user_id" text,
	"created_by_user_id" text,
	"name" text NOT NULL,
	"scope" text NOT NULL,
	"kind" text DEFAULT 'push' NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"policy" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"token_hash" text,
	"token_version" integer DEFAULT 0 NOT NULL,
	"token_scopes" text[] DEFAULT '{}'::text[] NOT NULL,
	"token_expires_at" timestamp with time zone,
	"token_issuer_id" text,
	"last_sync_at" timestamp with time zone,
	"disconnected_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "configuration_sources_orgId_id_unique" UNIQUE("org_id","id"),
	CONSTRAINT "configuration_source_scope" CHECK (("configuration_sources"."scope"='personal' and "configuration_sources"."owner_user_id" is not null) or ("configuration_sources"."scope"='workspace' and "configuration_sources"."owner_user_id" is null))
);
--> statement-breakpoint
ALTER TABLE "configuration_bindings" ADD CONSTRAINT "configuration_bindings_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "configuration_bindings" ADD CONSTRAINT "configuration_bindings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "configuration_bindings" ADD CONSTRAINT "configuration_bindings_org_id_source_id_configuration_sources_org_id_id_fk" FOREIGN KEY ("org_id","source_id") REFERENCES "public"."configuration_sources"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "configuration_objects" ADD CONSTRAINT "configuration_objects_org_id_source_id_configuration_sources_org_id_id_fk" FOREIGN KEY ("org_id","source_id") REFERENCES "public"."configuration_sources"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "configuration_plans" ADD CONSTRAINT "configuration_plans_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "configuration_plans" ADD CONSTRAINT "configuration_plans_org_id_source_id_configuration_sources_org_id_id_fk" FOREIGN KEY ("org_id","source_id") REFERENCES "public"."configuration_sources"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "configuration_resources" ADD CONSTRAINT "configuration_resources_org_id_source_id_configuration_sources_org_id_id_fk" FOREIGN KEY ("org_id","source_id") REFERENCES "public"."configuration_sources"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "configuration_revisions" ADD CONSTRAINT "configuration_revisions_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "configuration_revisions" ADD CONSTRAINT "configuration_revisions_org_id_source_id_configuration_sources_org_id_id_fk" FOREIGN KEY ("org_id","source_id") REFERENCES "public"."configuration_sources"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "configuration_sources" ADD CONSTRAINT "configuration_sources_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "configuration_sources" ADD CONSTRAINT "configuration_sources_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "configuration_sources" ADD CONSTRAINT "configuration_sources_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "configuration_sources" ADD CONSTRAINT "configuration_sources_token_issuer_id_users_id_fk" FOREIGN KEY ("token_issuer_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "configuration_bindings_org_id_agent_id_index" ON "configuration_bindings" USING btree ("org_id","agent_id");--> statement-breakpoint
CREATE INDEX "configuration_objects_expires_at_index" ON "configuration_objects" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "configuration_plans_source_id_created_at_index" ON "configuration_plans" USING btree ("source_id","created_at");--> statement-breakpoint
CREATE INDEX "configuration_plans_expires_at_index" ON "configuration_plans" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "configuration_plan_retry" ON "configuration_plans" USING btree ("source_id","idempotency_hash") WHERE "configuration_plans"."idempotency_hash" is not null;--> statement-breakpoint
CREATE INDEX "configuration_resources_org_id_source_id_retired_at_index" ON "configuration_resources" USING btree ("org_id","source_id","retired_at");--> statement-breakpoint
CREATE INDEX "configuration_resources_org_id_kind_name_index" ON "configuration_resources" USING btree ("org_id","kind","name");--> statement-breakpoint
CREATE INDEX "configuration_revisions_org_id_created_at_index" ON "configuration_revisions" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "configuration_sources_org_id_owner_user_id_index" ON "configuration_sources" USING btree ("org_id","owner_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "configuration_source_credential" ON "configuration_sources" USING btree ("token_hash") WHERE "configuration_sources"."token_hash" is not null;