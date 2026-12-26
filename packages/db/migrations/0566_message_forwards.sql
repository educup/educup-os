CREATE TABLE "message_forwards" (
	"message_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"message_created_at" timestamp with time zone NOT NULL,
	"source_ids" uuid[] NOT NULL,
	"starts" integer[] NOT NULL,
	"brought" jsonb NOT NULL,
	"kept" jsonb
);
--> statement-breakpoint
ALTER TABLE "message_forwards" ADD CONSTRAINT "message_forwards_org_id_channel_id_channels_org_id_id_fk" FOREIGN KEY ("org_id","channel_id") REFERENCES "public"."channels"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "message_forwards_source_ids_index" ON "message_forwards" USING gin ("source_ids");--> statement-breakpoint
CREATE INDEX "message_forwards_channel_id_index" ON "message_forwards" USING btree ("channel_id");
