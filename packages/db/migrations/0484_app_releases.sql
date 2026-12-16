CREATE TABLE "app_releases" (
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"actor_id" text NOT NULL,
	"revision" integer NOT NULL,
	"base" integer NOT NULL,
	"state" text NOT NULL,
	"target" integer,
	"commit" text NOT NULL,
	"digest" text NOT NULL,
	"archive" text,
	"bundle" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "app_releases_org_id_project_id_sequence_pk" PRIMARY KEY("org_id","project_id","sequence")
);
--> statement-breakpoint
ALTER TABLE "app_releases" ADD CONSTRAINT "app_releases_org_id_project_id_app_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."app_projects"("org_id","id") ON DELETE cascade ON UPDATE no action;