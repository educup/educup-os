CREATE TABLE "task_external_comments" (
	"org_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"connection_id" text NOT NULL,
	"message_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"comment_id" text,
	"origin" text NOT NULL,
	"state" text NOT NULL,
	"revision" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"retry_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_external_comments_org_id_message_id_pk" PRIMARY KEY("org_id","message_id"),
	CONSTRAINT "task_external_comments_orgId_provider_connectionId_commentId_unique" UNIQUE("org_id","provider","connection_id","comment_id")
);
--> statement-breakpoint
ALTER TABLE "task_external_links" ADD COLUMN "comments" text;--> statement-breakpoint
ALTER TABLE "task_external_comments" ADD CONSTRAINT "task_external_comments_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_external_comments" ADD CONSTRAINT "task_external_comments_task_id_issues_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_external_comments_task_id_index" ON "task_external_comments" USING btree ("task_id");