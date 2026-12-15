CREATE TABLE "dashboard_widget_placements" (
	"org_id" uuid NOT NULL,
	"dashboard_id" uuid NOT NULL,
	"widget_id" uuid NOT NULL,
	"position" double precision NOT NULL,
	"w" integer NOT NULL,
	"h" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dashboard_widget_placements" ADD CONSTRAINT "dashboard_widget_placements_dashboard_id_dashboards_id_fk" FOREIGN KEY ("dashboard_id") REFERENCES "public"."dashboards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboard_widget_placements" ADD CONSTRAINT "dashboard_widget_placements_widget_id_dashboard_widgets_id_fk" FOREIGN KEY ("widget_id") REFERENCES "public"."dashboard_widgets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "widget_placement_once" ON "dashboard_widget_placements" USING btree ("dashboard_id","widget_id");--> statement-breakpoint
CREATE INDEX "widget_placement_source" ON "dashboard_widget_placements" USING btree ("widget_id");