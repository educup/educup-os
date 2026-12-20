CREATE TABLE "github_project_creations" (
	"org_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"connection_id" text NOT NULL,
	"project_id" uuid PRIMARY KEY NOT NULL,
	"actor_id" text NOT NULL,
	"title" text NOT NULL,
	"visibility" text NOT NULL,
	"remote_id" text,
	"number" integer,
	"ready" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "github_project_creations" ADD CONSTRAINT "github_project_creations_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_project_creations" ADD CONSTRAINT "github_project_creations_project_id_issue_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."issue_projects"("id") ON DELETE cascade ON UPDATE no action;