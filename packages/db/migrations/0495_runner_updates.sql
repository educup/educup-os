ALTER TABLE "machines" ADD COLUMN "runner_report" jsonb;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "runner_auto" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "runner_request" text;