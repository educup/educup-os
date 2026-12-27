CREATE TABLE "studio_connections" (
	"org_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"actor_id" text NOT NULL,
	"revision" integer NOT NULL,
	"allowed" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "studio_connections_org_id_app_id_pk" PRIMARY KEY("org_id","app_id")
);
--> statement-breakpoint
CREATE TABLE "studio_deliveries" (
	"org_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"hook_id" uuid NOT NULL,
	"release_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"event_key" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"state" text NOT NULL,
	"lease" uuid,
	"due" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"status" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "studio_deliveries_org_id_app_id_id_pk" PRIMARY KEY("org_id","app_id","id")
);
--> statement-breakpoint
CREATE TABLE "studio_hooks" (
	"org_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"actor_id" text NOT NULL,
	"origin" text NOT NULL,
	"encrypted" text NOT NULL,
	"events" jsonb NOT NULL,
	"next_tick" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "studio_hooks_org_id_app_id_pk" PRIMARY KEY("org_id","app_id")
);
--> statement-breakpoint
ALTER TABLE "studio_connections" ADD CONSTRAINT "studio_connections_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_connections" ADD CONSTRAINT "studio_connections_org_id_app_id_studio_apps_org_id_app_id_fk" FOREIGN KEY ("org_id","app_id") REFERENCES "public"."studio_apps"("org_id","app_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_deliveries" ADD CONSTRAINT "studio_deliveries_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_deliveries" ADD CONSTRAINT "studio_deliveries_org_id_app_id_studio_apps_org_id_app_id_fk" FOREIGN KEY ("org_id","app_id") REFERENCES "public"."studio_apps"("org_id","app_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_hooks" ADD CONSTRAINT "studio_hooks_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_hooks" ADD CONSTRAINT "studio_hooks_org_id_app_id_studio_apps_org_id_app_id_fk" FOREIGN KEY ("org_id","app_id") REFERENCES "public"."studio_apps"("org_id","app_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "studio_event_slot" ON "studio_deliveries" USING btree ("org_id","app_id","event_key");--> statement-breakpoint
CREATE INDEX "studio_delivery_due" ON "studio_deliveries" USING btree ("state","due");--> statement-breakpoint
CREATE INDEX "studio_hook_tick" ON "studio_hooks" USING btree ("next_tick");