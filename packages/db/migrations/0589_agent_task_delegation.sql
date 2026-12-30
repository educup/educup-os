CREATE TABLE "agent_task_delegations" (
	"org_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"revision" uuid DEFAULT gen_random_uuid() NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_task_delegations_org_id_agent_id_pk" PRIMARY KEY("org_id","agent_id")
);
--> statement-breakpoint
CREATE TABLE "team_board_agent_policies" (
	"org_id" uuid NOT NULL,
	"provider" text DEFAULT 'github-team' NOT NULL,
	"connection_id" text NOT NULL,
	"project_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"repository_ids" text[] NOT NULL,
	"actions" text[] NOT NULL,
	"delegation_revision" uuid,
	"revision" uuid DEFAULT gen_random_uuid() NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_board_agent_policies_org_id_project_id_agent_id_pk" PRIMARY KEY("org_id","project_id","agent_id"),
	CONSTRAINT "team_board_agent_policies_provider" CHECK ("team_board_agent_policies"."provider" = 'github-team'),
	CONSTRAINT "team_board_agent_policies_actions" CHECK ("team_board_agent_policies"."actions" <@ array['create', 'edit', 'assign', 'status', 'sprint', 'close']::text[]),
	CONSTRAINT "team_board_agent_policies_whole" CHECK ((cardinality("team_board_agent_policies"."repository_ids") = 0) = (cardinality("team_board_agent_policies"."actions") = 0)
        and (cardinality("team_board_agent_policies"."actions") = 0 or "team_board_agent_policies"."delegation_revision" is not null))
);
--> statement-breakpoint
ALTER TABLE "project_integrations" ADD COLUMN "generation" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_task_delegations" ADD CONSTRAINT "agent_task_delegations_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_task_delegations" ADD CONSTRAINT "agent_task_delegations_org_id_agent_id_agents_org_id_id_fk" FOREIGN KEY ("org_id","agent_id") REFERENCES "public"."agents"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_board_agent_policies" ADD CONSTRAINT "team_board_agent_policies_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_board_agent_policies" ADD CONSTRAINT "team_board_agent_policies_agent_fk" FOREIGN KEY ("org_id","agent_id") REFERENCES "public"."agents"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_board_agent_policies" ADD CONSTRAINT "team_board_agent_policies_connection_fk" FOREIGN KEY ("org_id","provider","connection_id","project_id") REFERENCES "public"."project_integrations"("org_id","provider","connection_id","project_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_board_agent_policies_agent_idx" ON "team_board_agent_policies" USING btree ("org_id","agent_id");--> statement-breakpoint
-- However an agent is archived, what it was allowed to change ends there: bringing it back never brings that back too.
CREATE FUNCTION end_agent_task_delegation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE agent_task_delegations SET enabled = false, revision = gen_random_uuid(), updated_at = now()
    WHERE org_id = NEW.org_id AND agent_id = NEW.id;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER agent_archived_ends_delegation AFTER UPDATE OF archived_at ON agents
  FOR EACH ROW WHEN (OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL)
  EXECUTE FUNCTION end_agent_task_delegation();--> statement-breakpoint
-- Re-render the readers used by the audience gate (ADR 0283) after the board membership check.
CREATE OR REPLACE FUNCTION personal_channel_readers(p_org uuid, p_channel uuid) RETURNS SETOF text
  LANGUAGE sql STABLE AS $$
select ar.user_id from ((select cr.user_id from organization_members cr
  where cr.org_id = p_org and (exists (select 1 from "channels" pc where pc.id = p_channel
      and pc.kind = 'channel' and pc.visibility = 'public')
    or (exists (
    select 1 from "channel_members" rm where rm.channel_id = p_channel and rm.user_id = cr.user_id)
  or exists (select 1 from "channels" rc where rc.id = p_channel
    and ((rc.kind = 'channel' and exists (
    select 1 from organization_members pm
    where pm.org_id = rc.org_id and pm.user_id = cr.user_id
      and (pm.role = 'owner' or exists (
        select 1 from org_roles pr
        where pr.org_id = pm.org_id
          and (pr.kind = 'everyone' or pr.id in (
            select pmr.role_id from organization_member_roles pmr where pmr.org_id = pm.org_id and pmr.user_id = pm.user_id))
          and pr.permissions && array['administrator', 'administrator']::text[]))))
      or (rc.kind = 'task' and exists (
  select 1 from "issues" ti where ti.conversation_channel_id = p_channel and (exists (
    select 1 from organization_members pm
    where pm.org_id = ti.org_id and pm.user_id = cr.user_id
      and (pm.role = 'owner' or exists (
        select 1 from org_roles pr
        where pr.org_id = pm.org_id
          and (pr.kind = 'everyone' or pr.id in (
            select pmr.role_id from organization_member_roles pmr where pmr.org_id = pm.org_id and pmr.user_id = pm.user_id))
          and pr.permissions && array['administrator', 'administrator']::text[])))
    or (ti.restricted and cr.user_id = any(ti.audience_user_ids)
      -- A role revocation takes effect before the next pass refreshes the cached audience.
      and (ti.project_id is null or not exists (
        select 1 from "project_integrations" task_board
        where task_board.org_id = ti.org_id and task_board.project_id = ti.project_id and task_board.provider = 'github-team'
          and not coalesce(jsonb_exists(task_board.settings->'audience'->'userIds', cr.user_id::text),false)
          and not exists (select 1 from "organization_member_roles" task_role
            where task_role.org_id = task_board.org_id and task_role.user_id = cr.user_id
              and jsonb_exists(task_board.settings->'audience'->'roleIds', task_role.role_id::text)))))
    or (not ti.restricted and (ti.channel_id is null
      or exists (select 1 from "channel_members" tm where tm.channel_id = ti.channel_id and tm.user_id = cr.user_id)
      or exists (select 1 from "channels" tc where tc.id = ti.channel_id and tc.visibility = 'public'
        and tc.kind = 'channel'))))))
      or (rc.kind = 'file' and exists (select 1 from "artifacts" where "artifacts"."conversation_channel_id" = rc.id
    and "artifacts"."deleted_at" is null and (("artifacts"."channel_id" is null and (("artifacts"."created_by_type" = 'person' and "artifacts"."created_by_id" = cr.user_id)
    or exists (
    select 1 from organization_members pm
    where pm.org_id = "artifacts"."org_id" and pm.user_id = cr.user_id
      and (pm.role = 'owner' or exists (
        select 1 from org_roles pr
        where pr.org_id = pm.org_id
          and (pr.kind = 'everyone' or pr.id in (
            select pmr.role_id from organization_member_roles pmr where pmr.org_id = pm.org_id and pmr.user_id = pm.user_id))
          and pr.permissions && array['administrator', 'administrator']::text[]))))) or ("artifacts"."share" = 'everyone' or ("artifacts"."share" = 'people' and (cr.user_id = any("artifacts"."share_user_ids")
    or exists (
    select 1 from organization_members pm
    where pm.org_id = "artifacts"."org_id" and pm.user_id = cr.user_id
      and (pm.role = 'owner' or exists (
        select 1 from org_roles pr
        where pr.org_id = pm.org_id
          and (pr.kind = 'everyone' or pr.id in (
            select pmr.role_id from organization_member_roles pmr where pmr.org_id = pm.org_id and pmr.user_id = pm.user_id))
          and pr.permissions && array['administrator', 'administrator']::text[])))
    or exists (select 1 from organization_member_roles sr where sr.org_id = "artifacts"."org_id" and sr.user_id = cr.user_id
      and sr.role_id = any("artifacts"."share_role_ids")))))
    or (exists (
    select 1 from "channel_members" rm where rm.channel_id = "artifacts"."channel_id" and rm.user_id = cr.user_id)
  or exists (select 1 from "channels" rc where rc.id = "artifacts"."channel_id"
    and ((rc.kind = 'channel' and exists (
    select 1 from organization_members pm
    where pm.org_id = rc.org_id and pm.user_id = cr.user_id
      and (pm.role = 'owner' or exists (
        select 1 from org_roles pr
        where pr.org_id = pm.org_id
          and (pr.kind = 'everyone' or pr.id in (
            select pmr.role_id from organization_member_roles pmr where pmr.org_id = pm.org_id and pmr.user_id = pm.user_id))
          and pr.permissions && array['administrator', 'administrator']::text[]))))
      or (rc.kind = 'task' and exists (
  select 1 from "issues" ti where ti.conversation_channel_id = "artifacts"."channel_id" and (exists (
    select 1 from organization_members pm
    where pm.org_id = ti.org_id and pm.user_id = cr.user_id
      and (pm.role = 'owner' or exists (
        select 1 from org_roles pr
        where pr.org_id = pm.org_id
          and (pr.kind = 'everyone' or pr.id in (
            select pmr.role_id from organization_member_roles pmr where pmr.org_id = pm.org_id and pmr.user_id = pm.user_id))
          and pr.permissions && array['administrator', 'administrator']::text[])))
    or (ti.restricted and cr.user_id = any(ti.audience_user_ids)
      -- A role revocation takes effect before the next pass refreshes the cached audience.
      and (ti.project_id is null or not exists (
        select 1 from "project_integrations" task_board
        where task_board.org_id = ti.org_id and task_board.project_id = ti.project_id and task_board.provider = 'github-team'
          and not coalesce(jsonb_exists(task_board.settings->'audience'->'userIds', cr.user_id::text),false)
          and not exists (select 1 from "organization_member_roles" task_role
            where task_role.org_id = task_board.org_id and task_role.user_id = cr.user_id
              and jsonb_exists(task_board.settings->'audience'->'roleIds', task_role.role_id::text)))))
    or (not ti.restricted and (ti.channel_id is null
      or exists (select 1 from "channel_members" tm where tm.channel_id = ti.channel_id and tm.user_id = cr.user_id)
      or exists (select 1 from "channels" tc where tc.id = ti.channel_id and tc.visibility = 'public'
        and tc.kind = 'channel')))))))))
    or exists (select 1 from "channels" pc where pc.id = "artifacts"."channel_id" and pc.kind = 'channel'
      and pc.visibility = 'public')))))))))
  union select ar_r.user_id from organization_member_roles ar_r join "channels" ar_c on ar_c.id = p_channel
    where ar_r.org_id = p_org and ar_c.visibility = 'private' and cardinality(ar_c.audience_role_ids) > 0
      and ar_r.role_id = any(ar_c.audience_role_ids)) ar
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION personal_file_readers(p_org uuid, p_artifact uuid) RETURNS SETOF text
  LANGUAGE sql STABLE AS $$
select fx.user_id from artifacts fa cross join lateral (select om.user_id from organization_members om
  where om.org_id = p_org and (fa.share = 'everyone'
    or (fa.channel_id is not null and om.user_id in (select user_id from ((select cr.user_id from organization_members cr
  where cr.org_id = p_org and (exists (select 1 from "channels" pc where pc.id = fa.channel_id
      and pc.kind = 'channel' and pc.visibility = 'public')
    or (exists (
    select 1 from "channel_members" rm where rm.channel_id = fa.channel_id and rm.user_id = cr.user_id)
  or exists (select 1 from "channels" rc where rc.id = fa.channel_id
    and ((rc.kind = 'channel' and exists (
    select 1 from organization_members pm
    where pm.org_id = rc.org_id and pm.user_id = cr.user_id
      and (pm.role = 'owner' or exists (
        select 1 from org_roles pr
        where pr.org_id = pm.org_id
          and (pr.kind = 'everyone' or pr.id in (
            select pmr.role_id from organization_member_roles pmr where pmr.org_id = pm.org_id and pmr.user_id = pm.user_id))
          and pr.permissions && array['administrator', 'administrator']::text[]))))
      or (rc.kind = 'task' and exists (
  select 1 from "issues" ti where ti.conversation_channel_id = fa.channel_id and (exists (
    select 1 from organization_members pm
    where pm.org_id = ti.org_id and pm.user_id = cr.user_id
      and (pm.role = 'owner' or exists (
        select 1 from org_roles pr
        where pr.org_id = pm.org_id
          and (pr.kind = 'everyone' or pr.id in (
            select pmr.role_id from organization_member_roles pmr where pmr.org_id = pm.org_id and pmr.user_id = pm.user_id))
          and pr.permissions && array['administrator', 'administrator']::text[])))
    or (ti.restricted and cr.user_id = any(ti.audience_user_ids)
      -- A role revocation takes effect before the next pass refreshes the cached audience.
      and (ti.project_id is null or not exists (
        select 1 from "project_integrations" task_board
        where task_board.org_id = ti.org_id and task_board.project_id = ti.project_id and task_board.provider = 'github-team'
          and not coalesce(jsonb_exists(task_board.settings->'audience'->'userIds', cr.user_id::text),false)
          and not exists (select 1 from "organization_member_roles" task_role
            where task_role.org_id = task_board.org_id and task_role.user_id = cr.user_id
              and jsonb_exists(task_board.settings->'audience'->'roleIds', task_role.role_id::text)))))
    or (not ti.restricted and (ti.channel_id is null
      or exists (select 1 from "channel_members" tm where tm.channel_id = ti.channel_id and tm.user_id = cr.user_id)
      or exists (select 1 from "channels" tc where tc.id = ti.channel_id and tc.visibility = 'public'
        and tc.kind = 'channel'))))))
      or (rc.kind = 'file' and exists (select 1 from "artifacts" where "artifacts"."conversation_channel_id" = rc.id
    and "artifacts"."deleted_at" is null and (("artifacts"."channel_id" is null and (("artifacts"."created_by_type" = 'person' and "artifacts"."created_by_id" = cr.user_id)
    or exists (
    select 1 from organization_members pm
    where pm.org_id = "artifacts"."org_id" and pm.user_id = cr.user_id
      and (pm.role = 'owner' or exists (
        select 1 from org_roles pr
        where pr.org_id = pm.org_id
          and (pr.kind = 'everyone' or pr.id in (
            select pmr.role_id from organization_member_roles pmr where pmr.org_id = pm.org_id and pmr.user_id = pm.user_id))
          and pr.permissions && array['administrator', 'administrator']::text[]))))) or ("artifacts"."share" = 'everyone' or ("artifacts"."share" = 'people' and (cr.user_id = any("artifacts"."share_user_ids")
    or exists (
    select 1 from organization_members pm
    where pm.org_id = "artifacts"."org_id" and pm.user_id = cr.user_id
      and (pm.role = 'owner' or exists (
        select 1 from org_roles pr
        where pr.org_id = pm.org_id
          and (pr.kind = 'everyone' or pr.id in (
            select pmr.role_id from organization_member_roles pmr where pmr.org_id = pm.org_id and pmr.user_id = pm.user_id))
          and pr.permissions && array['administrator', 'administrator']::text[])))
    or exists (select 1 from organization_member_roles sr where sr.org_id = "artifacts"."org_id" and sr.user_id = cr.user_id
      and sr.role_id = any("artifacts"."share_role_ids")))))
    or (exists (
    select 1 from "channel_members" rm where rm.channel_id = "artifacts"."channel_id" and rm.user_id = cr.user_id)
  or exists (select 1 from "channels" rc where rc.id = "artifacts"."channel_id"
    and ((rc.kind = 'channel' and exists (
    select 1 from organization_members pm
    where pm.org_id = rc.org_id and pm.user_id = cr.user_id
      and (pm.role = 'owner' or exists (
        select 1 from org_roles pr
        where pr.org_id = pm.org_id
          and (pr.kind = 'everyone' or pr.id in (
            select pmr.role_id from organization_member_roles pmr where pmr.org_id = pm.org_id and pmr.user_id = pm.user_id))
          and pr.permissions && array['administrator', 'administrator']::text[]))))
      or (rc.kind = 'task' and exists (
  select 1 from "issues" ti where ti.conversation_channel_id = "artifacts"."channel_id" and (exists (
    select 1 from organization_members pm
    where pm.org_id = ti.org_id and pm.user_id = cr.user_id
      and (pm.role = 'owner' or exists (
        select 1 from org_roles pr
        where pr.org_id = pm.org_id
          and (pr.kind = 'everyone' or pr.id in (
            select pmr.role_id from organization_member_roles pmr where pmr.org_id = pm.org_id and pmr.user_id = pm.user_id))
          and pr.permissions && array['administrator', 'administrator']::text[])))
    or (ti.restricted and cr.user_id = any(ti.audience_user_ids)
      -- A role revocation takes effect before the next pass refreshes the cached audience.
      and (ti.project_id is null or not exists (
        select 1 from "project_integrations" task_board
        where task_board.org_id = ti.org_id and task_board.project_id = ti.project_id and task_board.provider = 'github-team'
          and not coalesce(jsonb_exists(task_board.settings->'audience'->'userIds', cr.user_id::text),false)
          and not exists (select 1 from "organization_member_roles" task_role
            where task_role.org_id = task_board.org_id and task_role.user_id = cr.user_id
              and jsonb_exists(task_board.settings->'audience'->'roleIds', task_role.role_id::text)))))
    or (not ti.restricted and (ti.channel_id is null
      or exists (select 1 from "channel_members" tm where tm.channel_id = ti.channel_id and tm.user_id = cr.user_id)
      or exists (select 1 from "channels" tc where tc.id = ti.channel_id and tc.visibility = 'public'
        and tc.kind = 'channel')))))))))
    or exists (select 1 from "channels" pc where pc.id = "artifacts"."channel_id" and pc.kind = 'channel'
      and pc.visibility = 'public')))))))))
  union select ar_r.user_id from organization_member_roles ar_r join "channels" ar_c on ar_c.id = fa.channel_id
    where ar_r.org_id = p_org and ar_c.visibility = 'private' and cardinality(ar_c.audience_role_ids) > 0
      and ar_r.role_id = any(ar_c.audience_role_ids)) fr))
    or (fa.share = 'people' and om.user_id = any(fa.share_user_ids))
    or (fa.share = 'people' and exists (select 1 from organization_member_roles fr_r where fr_r.org_id = p_org
      and fr_r.user_id = om.user_id and fr_r.role_id = any(fa.share_role_ids)))
    or ((fa.share = 'people' or fa.channel_id is null) and exists (
    select 1 from organization_members pm
    where pm.org_id = p_org and pm.user_id = om.user_id
      and (pm.role = 'owner' or exists (
        select 1 from org_roles pr
        where pr.org_id = pm.org_id
          and (pr.kind = 'everyone' or pr.id in (
            select pmr.role_id from organization_member_roles pmr where pmr.org_id = pm.org_id and pmr.user_id = pm.user_id))
          and pr.permissions && array['administrator', 'administrator']::text[])))))) fx where fa.org_id = p_org and fa.id = p_artifact
$$;
