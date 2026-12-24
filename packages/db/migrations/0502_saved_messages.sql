CREATE TABLE "saved_messages" (
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"channel_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"saved_at" timestamp with time zone,
	"remind_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "saved_messages_org_id_user_id_message_id_pk" PRIMARY KEY("org_id","user_id","message_id"),
	CONSTRAINT "saved_messages_kept_for" CHECK ("saved_messages"."saved_at" is not null or "saved_messages"."remind_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "saved_messages" ADD CONSTRAINT "saved_messages_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_messages" ADD CONSTRAINT "saved_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_messages" ADD CONSTRAINT "saved_messages_org_id_channel_id_channels_org_id_id_fk" FOREIGN KEY ("org_id","channel_id") REFERENCES "public"."channels"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "saved_messages_org_id_channel_id_index" ON "saved_messages" USING btree ("org_id","channel_id");--> statement-breakpoint
CREATE INDEX "saved_messages_message" ON "saved_messages" USING btree ("org_id","message_id");--> statement-breakpoint
CREATE INDEX "saved_messages_due" ON "saved_messages" USING btree ("remind_at") WHERE "saved_messages"."remind_at" is not null;