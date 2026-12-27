CREATE TABLE "panel_approvals" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"operator_id" text NOT NULL,
	"assistant_id" uuid,
	"reviewer_id" text,
	"digest" text NOT NULL,
	"state" text DEFAULT 'requested' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"claimed_at" timestamp with time zone,
	CONSTRAINT "panel_approvals_org_id_id_pk" PRIMARY KEY("org_id","id")
);
--> statement-breakpoint
ALTER TABLE "panel_approvals" ADD CONSTRAINT "panel_approvals_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "panel_approvals" ADD CONSTRAINT "panel_approvals_org_id_operator_id_organization_members_org_id_user_id_fk" FOREIGN KEY ("org_id","operator_id") REFERENCES "public"."organization_members"("org_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "panel_approvals" ADD CONSTRAINT "panel_approvals_org_id_reviewer_id_organization_members_org_id_user_id_fk" FOREIGN KEY ("org_id","reviewer_id") REFERENCES "public"."organization_members"("org_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "panel_approvals" ADD CONSTRAINT "panel_approvals_org_id_assistant_id_agents_org_id_id_fk" FOREIGN KEY ("org_id","assistant_id") REFERENCES "public"."agents"("org_id","id") ON DELETE cascade ON UPDATE no action;