ALTER TABLE "project_integrations" ADD COLUMN "lease" uuid;--> statement-breakpoint
ALTER TABLE "project_integrations" ADD COLUMN "lease_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "project_integrations" ADD COLUMN "next_sync" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "project_integrations" ADD COLUMN "failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "project_sync_events" ADD COLUMN "conflict" jsonb;