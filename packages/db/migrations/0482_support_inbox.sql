CREATE TABLE "support_accounts" (
	"org_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"rest_grant_at" timestamp with time zone,
	"reply_sla_minutes" integer,
	"cursor" text,
	"generation" integer DEFAULT 0 NOT NULL,
	"complete" boolean DEFAULT false NOT NULL,
	CONSTRAINT "support_accounts_org_id_connection_id_pk" PRIMARY KEY("org_id","connection_id")
);
--> statement-breakpoint
CREATE TABLE "support_conversations" (
	"org_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"state" text NOT NULL,
	"queue_id" text NOT NULL,
	"assignee_id" text,
	"waiting_since" timestamp with time zone,
	"sla_due_at" timestamp with time zone,
	"sla_sent_at" timestamp with time zone,
	"reconcile_live" boolean DEFAULT false NOT NULL,
	"reconcile_token" uuid,
	"title" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "support_conversations_org_id_connection_id_external_id_pk" PRIMARY KEY("org_id","connection_id","external_id")
);
--> statement-breakpoint
CREATE TABLE "support_events" (
	"org_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_events_org_id_connection_id_event_id_pk" PRIMARY KEY("org_id","connection_id","event_id")
);
--> statement-breakpoint
CREATE TABLE "support_operators" (
	"org_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"provider_admin_id" text,
	"queue_ids" text[] NOT NULL,
	"user_id" text NOT NULL,
	CONSTRAINT "support_operators_org_id_connection_id_user_id_pk" PRIMARY KEY("org_id","connection_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "support_reads" (
	"org_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"user_id" text NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "support_reads_org_id_connection_id_external_id_user_id_pk" PRIMARY KEY("org_id","connection_id","external_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "support_accounts" ADD CONSTRAINT "support_accounts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_conversations" ADD CONSTRAINT "support_conversations_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_conversations" ADD CONSTRAINT "support_conversations_org_id_connection_id_support_accounts_org_id_connection_id_fk" FOREIGN KEY ("org_id","connection_id") REFERENCES "public"."support_accounts"("org_id","connection_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_events" ADD CONSTRAINT "support_events_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_events" ADD CONSTRAINT "support_events_org_id_connection_id_support_accounts_org_id_connection_id_fk" FOREIGN KEY ("org_id","connection_id") REFERENCES "public"."support_accounts"("org_id","connection_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_operators" ADD CONSTRAINT "support_operators_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_operators" ADD CONSTRAINT "support_operators_org_id_connection_id_support_accounts_org_id_connection_id_fk" FOREIGN KEY ("org_id","connection_id") REFERENCES "public"."support_accounts"("org_id","connection_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_operators" ADD CONSTRAINT "support_operators_org_id_user_id_organization_members_org_id_user_id_fk" FOREIGN KEY ("org_id","user_id") REFERENCES "public"."organization_members"("org_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_reads" ADD CONSTRAINT "support_reads_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_reads" ADD CONSTRAINT "support_reads_org_id_connection_id_user_id_support_operators_org_id_connection_id_user_id_fk" FOREIGN KEY ("org_id","connection_id","user_id") REFERENCES "public"."support_operators"("org_id","connection_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_reads" ADD CONSTRAINT "support_reads_org_id_connection_id_external_id_support_conversations_org_id_connection_id_external_id_fk" FOREIGN KEY ("org_id","connection_id","external_id") REFERENCES "public"."support_conversations"("org_id","connection_id","external_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_due" ON "support_conversations" USING btree ("org_id","connection_id","sla_due_at");--> statement-breakpoint
CREATE INDEX "support_queue" ON "support_conversations" USING btree ("org_id","connection_id","updated_at","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "support_admin" ON "support_operators" USING btree ("org_id","connection_id","provider_admin_id");