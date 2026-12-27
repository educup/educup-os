CREATE TABLE "workspace_app_events" (
	"org_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"actor_id" text NOT NULL,
	"action" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_app_events_org_id_app_id_action_pk" PRIMARY KEY("org_id","app_id","action")
);
--> statement-breakpoint
CREATE TABLE "workspace_apps" (
	"org_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"name" text NOT NULL,
	"category" text NOT NULL,
	"url" text NOT NULL,
	"audience" text NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "workspace_apps_org_id_id_pk" PRIMARY KEY("org_id","id")
);
--> statement-breakpoint
ALTER TABLE "workspace_app_events" ADD CONSTRAINT "workspace_app_events_org_id_app_id_workspace_apps_org_id_id_fk" FOREIGN KEY ("org_id","app_id") REFERENCES "public"."workspace_apps"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_apps" ADD CONSTRAINT "workspace_apps_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;