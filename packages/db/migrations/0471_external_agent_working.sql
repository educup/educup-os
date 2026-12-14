ALTER TABLE "external_agent_wakes" ADD COLUMN "working_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "external_agent_wakes" ADD COLUMN "working_until" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "external_agent_wakes_message_idx" ON "external_agent_wakes" USING btree ("org_id","message_id");--> statement-breakpoint
CREATE INDEX "external_agent_wakes_working_idx" ON "external_agent_wakes" USING btree ("channel_id") WHERE "external_agent_wakes"."working_until" is not null;