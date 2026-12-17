CREATE TABLE "inbox_message_reads" (
	"org_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"message_id" uuid NOT NULL,
	CONSTRAINT "inbox_message_reads_org_id_user_id_channel_id_message_id_pk" PRIMARY KEY("org_id","user_id","channel_id","message_id")
);
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "prior_message_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "inbox_message_reads" ADD CONSTRAINT "inbox_message_reads_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_message_reads" ADD CONSTRAINT "inbox_message_reads_org_id_channel_id_channels_org_id_id_fk" FOREIGN KEY ("org_id","channel_id") REFERENCES "public"."channels"("org_id","id") ON DELETE cascade ON UPDATE no action;