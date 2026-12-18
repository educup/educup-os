CREATE TABLE "github_preview_grants" (
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"account_id" text NOT NULL,
	"version" uuid NOT NULL,
	"identity" text NOT NULL,
	"account" text NOT NULL,
	"app" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"sealed" jsonb NOT NULL,
	CONSTRAINT "github_preview_grants_org_id_user_id_pk" PRIMARY KEY("org_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "github_preview_preferences" (
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"mode" text NOT NULL,
	CONSTRAINT "github_preview_preferences_org_id_user_id_pk" PRIMARY KEY("org_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "github_preview_settings" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"private_enabled" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
ALTER TABLE "github_preview_grants" ADD CONSTRAINT "github_preview_grants_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_preview_grants" ADD CONSTRAINT "github_preview_grants_org_id_user_id_organization_members_org_id_user_id_fk" FOREIGN KEY ("org_id","user_id") REFERENCES "public"."organization_members"("org_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_preview_preferences" ADD CONSTRAINT "github_preview_preferences_org_id_user_id_organization_members_org_id_user_id_fk" FOREIGN KEY ("org_id","user_id") REFERENCES "public"."organization_members"("org_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_preview_settings" ADD CONSTRAINT "github_preview_settings_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "github_preview_grants_expires_at_index" ON "github_preview_grants" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "github_preview_grants_account_id_index" ON "github_preview_grants" USING btree ("account_id");