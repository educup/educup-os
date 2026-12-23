-- The threads there are (0502 keeps them from then on). No transaction holds this migration (`migrateInSteps`): the
-- version still serving goes on posting while it runs, and a thread it posts in meanwhile makes its own row, whole. Each
-- statement stands being run again.
INSERT INTO "thread_activity" (root_message_id, org_id, channel_id, root_at, root_author, root_routine,
    root_gone, replies, talks, participants, last_reply_id,
    last_reply_at, last_at)
  WITH shown AS (
    SELECT m.id, m.created_at, m.org_id, m.channel_id, m.thread_id, k.mark,
        thread_reply_author(m.author_type, m.author_user_id, m.author_agent_id) AS author
      FROM messages m CROSS JOIN LATERAL (SELECT thread_reply_mark(m.meta) AS mark) k
      WHERE m.thread_id IS NOT NULL AND m.deleted_at IS NULL AND k.mark IS NOT NULL
  ), counted AS (
    SELECT r.thread_id, count(*) FILTER (WHERE r.talk IS NULL) AS replies,
        coalesce(array_agg(DISTINCT r.talk) FILTER (WHERE r.talk IS NOT NULL), '{}') AS talks
      FROM (SELECT s.thread_id, CASE WHEN s.mark <> '' THEN thread_reply_talk(s.mark) END AS talk FROM shown s) r
      GROUP BY r.thread_id
  ), wrote AS (
    SELECT w.thread_id, array_agg(w.author ORDER BY w.at, w.author) AS participants
      FROM (SELECT s.thread_id, s.author, min(s.created_at) AS at FROM shown s WHERE s.author IS NOT NULL
        GROUP BY s.thread_id, s.author) w
      GROUP BY w.thread_id
  ), newest AS (
    SELECT DISTINCT ON (s.thread_id) s.thread_id, s.org_id, s.channel_id, s.id, s.created_at FROM shown s
      ORDER BY s.thread_id, s.created_at DESC, s.id DESC
  )
  SELECT n.thread_id, n.org_id, n.channel_id, root.created_at,
      thread_reply_author(root.author_type, root.author_user_id, root.author_agent_id),
      coalesce(root.meta->'routine' IS NOT NULL, false),
      root.id IS NULL OR thread_root_gone(root.thread_id, root.deleted_at, root.meta), c.replies, c.talks, coalesce(w.participants, '{}'), n.id, n.created_at,
      n.created_at
    FROM newest n JOIN counted c USING (thread_id) LEFT JOIN wrote w USING (thread_id)
      LEFT JOIN messages root ON root.id = n.thread_id
  ON CONFLICT (root_message_id) DO NOTHING;--> statement-breakpoint
INSERT INTO "thread_activity" (root_message_id, org_id, channel_id, root_at, root_author, root_routine,
    root_gone, last_at)
  SELECT t.root_message_id, t.org_id, t.channel_id, m.created_at,
      thread_reply_author(m.author_type, m.author_user_id, m.author_agent_id), m.meta->'routine' IS NOT NULL,
      thread_root_gone(m.thread_id, m.deleted_at, m.meta), m.created_at FROM threads t
    JOIN messages m ON m.id = t.root_message_id AND m.org_id = t.org_id
  ON CONFLICT (root_message_id) DO NOTHING;--> statement-breakpoint
-- deploy-safe: a build of this same index that failed on the way, which no version reads
DROP INDEX CONCURRENTLY IF EXISTS "thread_activity_list";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "thread_activity_list" ON "thread_activity" USING btree ("channel_id","last_at","root_message_id");--> statement-breakpoint
-- The first lists come before the database would look at its new table by itself.
ANALYZE "thread_activity";
