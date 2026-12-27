-- Keep only the notice discriminator on the shared row. Text and arbitrary keys stay on the held copy.
-- deploy-safe: renamed and replaced in this transaction, preserving the rules for external agents and the core.
ALTER FUNCTION held_meta_rule(text) RENAME TO held_meta_rule_with_origins;--> statement-breakpoint
CREATE OR REPLACE FUNCTION held_meta_rule(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  select coalesce('{"notice.kind":"enum:agent_note|call_answered|call_missed|channel_work|code_session|coding_session|consult_reply|first_delivery|follow_up|github_check|github_event|hand_off|joined|left|member_joined|poll_result|proposal_result|routine_handoff|run_stopped|talker_reply|thumbs_up|video_result|wait_result|wake_skipped|work_check_in|work_follow_up"}'::jsonb ->> p, held_meta_rule_with_origins(p))
$$;
