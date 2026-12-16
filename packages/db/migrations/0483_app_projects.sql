CREATE TABLE "app_drafts" (
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"content" text NOT NULL,
	"checkpoints" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"token_hash" text,
	"expires_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_drafts_org_id_project_id_user_id_pk" PRIMARY KEY("org_id","project_id","user_id"),
	CONSTRAINT "app_drafts_tokenHash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "app_projects" (
	"org_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"name" text NOT NULL,
	"template" text NOT NULL,
	"editor_role_id" uuid,
	"archived_at" timestamp with time zone,
	CONSTRAINT "app_projects_org_id_id_pk" PRIMARY KEY("org_id","id")
);
--> statement-breakpoint
ALTER TABLE "app_drafts" ADD CONSTRAINT "app_drafts_org_id_project_id_app_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."app_projects"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_projects" ADD CONSTRAINT "app_projects_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_projects" ADD CONSTRAINT "app_projects_editor_role_id_org_roles_id_fk" FOREIGN KEY ("editor_role_id") REFERENCES "public"."org_roles"("id") ON DELETE set null ON UPDATE no action;