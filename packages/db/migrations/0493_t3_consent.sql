ALTER TABLE "oauth_app_requests" ADD COLUMN "t3_bridge" text;--> statement-breakpoint
ALTER TABLE "t3_bindings" ADD COLUMN "oauth_revision" uuid DEFAULT gen_random_uuid() NOT NULL;