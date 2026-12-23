-- What a list says of each thread's replies, kept as they change (ADR 0332). The database keeps it, not the server's
-- code: about ninety places change a message, and while a deploy migrates, and after a rollback, a version that knows
-- nothing of this table goes on posting. Filled for the threads there are by the next migration.
CREATE TABLE "thread_activity" (
	"root_message_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"root_at" timestamp with time zone,
	"root_author" text,
	"root_routine" boolean DEFAULT false NOT NULL,
	"root_gone" boolean DEFAULT false NOT NULL,
	"replies" integer DEFAULT 0 NOT NULL,
	"talks" text[] DEFAULT '{}'::text[] NOT NULL,
	"last_reply_id" uuid,
	"last_reply_at" timestamp with time zone,
	"last_at" timestamp with time zone NOT NULL,
	"participants" text[] DEFAULT '{}'::text[] NOT NULL,
	"counted_by" text
);
--> statement-breakpoint
ALTER TABLE "thread_activity" ADD CONSTRAINT "thread_activity_org_id_channel_id_channels_org_id_id_fk" FOREIGN KEY ("org_id","channel_id") REFERENCES "public"."channels"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- What a message's `meta` makes of it in its thread: null, not a reply (a notice people never hear of, or an agent's
-- sticker or GIF after its own reply, ADR 0091); empty, a reply of its own; else the question (`c:`) or the long work
-- (`w:`) whose messages draw as one row. The engine's `quietNoticeSql` and `repliesCountSql`: a test fails when they
-- drift, and a change here is a migration that counts again the threads it touches.
CREATE FUNCTION "thread_reply_mark"(meta jsonb) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN coalesce(meta->'notice'->>'kind', '') IN ('channel_work', 'agent_note', 'wait_result', 'proposal_result', 'poll_result', 'work_check_in', 'work_follow_up', 'member_joined', 'first_delivery', 'video_result', 'run_stopped', 'follow_up', 'wake_skipped', 'github_check', 'code_session', 'hand_off', 'joined', 'left')
      OR meta->>'mediaAfter' IS NOT NULL THEN NULL
    WHEN meta->'notice'->>'kind' = 'consult_reply' THEN coalesce('c:' || (meta->'notice'->'refs'->>'consultationId'), '')
    WHEN coalesce(meta->'workUpdate'->>'id', meta->'workEnd'->>'id') ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      AND NOT jsonb_exists_any(meta, array['approvalId', 'question', 'secretRequest', 'files', 'artifacts', 'media', 'actionCard'])
      THEN 'w:' || coalesce(meta->'workUpdate'->>'id', meta->'workEnd'->>'id')
    ELSE '' END
$$;--> statement-breakpoint
-- The question or hand-off a mark counts for, null for a reply of its own: a long work is its hand-off's, if it has one.
CREATE FUNCTION "thread_reply_talk"(mark text) RETURNS text LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT CASE left(mark, 2)
    WHEN 'c:' THEN substr(mark, 3)
    WHEN 'w:' THEN (SELECT w.consultation_id::text FROM agent_works w WHERE w.id = substr(mark, 3)::uuid) END
$$;--> statement-breakpoint
CREATE FUNCTION "thread_reply_author"(author_type author_type, author_user_id text, author_agent_id uuid) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN author_type = 'person' THEN 'person:' || author_user_id
    ELSE author_type::text || ':' || author_agent_id::text END
$$;--> statement-breakpoint
-- Whether a root is no thread's any more: deleted with no line left in its place, or moved into another thread.
CREATE FUNCTION "thread_root_gone"(thread_id uuid, deleted_at timestamptz, meta jsonb) RETURNS boolean
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT thread_id IS NOT NULL OR (deleted_at IS NOT NULL AND meta->'messageDeleted' IS DISTINCT FROM 'true'::jsonb)
$$;--> statement-breakpoint
-- This transaction, apart from any other there was, also one of a cluster this database was copied from.
CREATE FUNCTION "thread_activity_transaction"() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT pg_current_xact_id()::text || '@' || extract(epoch FROM now())::text
$$;--> statement-breakpoint
-- Counts one thread again, all of it. Its row is taken first and the replies read after, in a statement of their own,
-- so a reply another transaction adds meanwhile is either read here or waits to add itself to what this leaves.
CREATE FUNCTION "thread_activity_count"(p_org uuid, p_channel uuid, p_root uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  n integer;
  folded text[];
  who text[];
  newest_id uuid;
  newest_at timestamptz;
  began timestamptz;
  starter text;
  routine boolean;
  gone boolean;
BEGIN
  -- Its channel went in this same transaction: the row goes with it.
  IF NOT EXISTS (SELECT 1 FROM channels c WHERE c.id = p_channel) THEN RETURN; END IF;
  INSERT INTO thread_activity (root_message_id, org_id, channel_id, last_at) VALUES (p_root, p_org, p_channel, 'epoch')
    ON CONFLICT (root_message_id) DO NOTHING;
  PERFORM 1 FROM thread_activity a WHERE a.root_message_id = p_root FOR UPDATE;
  SELECT count(*) FILTER (WHERE r.talk IS NULL),
      coalesce(array_agg(DISTINCT r.talk) FILTER (WHERE r.talk IS NOT NULL), '{}')
    INTO n, folded
    FROM (SELECT thread_reply_talk(x.mark) AS talk FROM (SELECT thread_reply_mark(m.meta) AS mark FROM messages m
      WHERE m.thread_id = p_root AND m.deleted_at IS NULL) x WHERE x.mark IS NOT NULL) r;
  SELECT coalesce(array_agg(w.author ORDER BY w.at, w.author), '{}') INTO who
    FROM (SELECT thread_reply_author(m.author_type, m.author_user_id, m.author_agent_id) AS author, min(m.created_at) AS at
      FROM messages m WHERE m.thread_id = p_root AND m.deleted_at IS NULL AND thread_reply_mark(m.meta) IS NOT NULL
      GROUP BY 1) w WHERE w.author IS NOT NULL;
  SELECT m.id, m.created_at INTO newest_id, newest_at FROM messages m
    WHERE m.thread_id = p_root AND m.deleted_at IS NULL AND thread_reply_mark(m.meta) IS NOT NULL
    ORDER BY m.created_at DESC, m.id DESC LIMIT 1;
  SELECT m.created_at, thread_reply_author(m.author_type, m.author_user_id, m.author_agent_id),
      m.meta->'routine' IS NOT NULL, thread_root_gone(m.thread_id, m.deleted_at, m.meta)
    INTO began, starter, routine, gone FROM messages m WHERE m.id = p_root;
  -- No reply people see and no state of its own: no thread.
  IF newest_id IS NULL AND (began IS NULL
    OR NOT EXISTS (SELECT 1 FROM threads t WHERE t.org_id = p_org AND t.root_message_id = p_root)) THEN
    DELETE FROM thread_activity a WHERE a.root_message_id = p_root;
    RETURN;
  END IF;
  UPDATE thread_activity a SET root_at = began, root_author = starter,
    root_routine = coalesce(routine, false), root_gone = coalesce(gone, true), replies = n, talks = folded, participants = who, last_reply_id = newest_id,
    last_reply_at = newest_at, last_at = coalesce(newest_at, began), counted_by = thread_activity_transaction()
    WHERE a.root_message_id = p_root;
END $$;--> statement-breakpoint
-- Something left a thread or changed in it. A thread with no row has nothing to correct: the row is made whole.
CREATE FUNCTION "thread_activity_again"(p_org uuid, p_channel uuid, p_root uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  counted text;
BEGIN
  SELECT coalesce(a.counted_by, '') INTO counted FROM thread_activity a WHERE a.root_message_id = p_root FOR UPDATE;
  IF NOT FOUND OR counted = thread_activity_transaction() THEN RETURN; END IF;
  PERFORM thread_activity_count(p_org, p_channel, p_root);
END $$;--> statement-breakpoint
CREATE FUNCTION "thread_activity_reply"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  mark text;
  talk text;
  author text;
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.thread_id IS NOT NULL AND OLD.deleted_at IS NULL
    AND thread_reply_mark(OLD.meta) IS NOT NULL THEN
    PERFORM thread_activity_again(OLD.org_id, OLD.channel_id, OLD.thread_id);
    IF TG_OP = 'DELETE' OR NEW.thread_id IS NOT DISTINCT FROM OLD.thread_id THEN RETURN NULL; END IF;
  END IF;
  IF TG_OP = 'DELETE' OR NEW.thread_id IS NULL OR NEW.deleted_at IS NOT NULL THEN RETURN NULL; END IF;
  mark := thread_reply_mark(NEW.meta);
  IF mark IS NULL THEN RETURN NULL; END IF;
  -- The usual one: a new reply, added to what is there.
  IF mark <> '' THEN talk := thread_reply_talk(mark); END IF;
  author := thread_reply_author(NEW.author_type, NEW.author_user_id, NEW.author_agent_id);
  UPDATE thread_activity a SET
      replies = a.replies + CASE WHEN talk IS NULL THEN 1 ELSE 0 END,
      talks = CASE WHEN talk IS NULL OR talk = ANY(a.talks) THEN a.talks ELSE a.talks || talk END,
      participants = CASE WHEN author IS NULL OR author = ANY(a.participants) THEN a.participants
        ELSE a.participants || author END,
      last_reply_id = CASE WHEN a.last_reply_id IS NULL OR (NEW.created_at, NEW.id) > (a.last_reply_at, a.last_reply_id)
        THEN NEW.id ELSE a.last_reply_id END,
      last_reply_at = greatest(a.last_reply_at, NEW.created_at),
      last_at = greatest(a.last_reply_at, NEW.created_at)
    WHERE a.root_message_id = NEW.thread_id AND a.counted_by IS DISTINCT FROM thread_activity_transaction();
  IF FOUND OR EXISTS (SELECT 1 FROM thread_activity a WHERE a.root_message_id = NEW.thread_id) THEN RETURN NULL; END IF;
  PERFORM thread_activity_count(NEW.org_id, NEW.channel_id, NEW.thread_id);
  RETURN NULL;
END $$;--> statement-breakpoint
-- A root deleted, or put in another thread, and back, whose author left the server, or given another time: read again as
-- it is now. Given a time in another month, its row leaves one partition for another, which is a deletion to a trigger.
CREATE FUNCTION "thread_activity_root"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM thread_activity a WHERE a.root_message_id = OLD.id) THEN RETURN NULL; END IF;
  UPDATE thread_activity a SET root_gone = thread_root_gone(m.thread_id, m.deleted_at, m.meta),
      root_author = thread_reply_author(m.author_type, m.author_user_id, m.author_agent_id), root_at = m.created_at,
      last_at = coalesce(a.last_reply_at, m.created_at)
    FROM messages m WHERE a.root_message_id = OLD.id AND m.id = OLD.id;
  IF NOT FOUND THEN UPDATE thread_activity a SET root_gone = true WHERE a.root_message_id = OLD.id; END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE FUNCTION "thread_activity_state"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM thread_activity_again(OLD.org_id, OLD.channel_id, OLD.root_message_id);
  ELSIF NOT EXISTS (SELECT 1 FROM thread_activity a WHERE a.root_message_id = NEW.root_message_id) THEN
    PERFORM thread_activity_count(NEW.org_id, NEW.channel_id, NEW.root_message_id);
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
-- As the transaction commits, not at the statement: two that write in the same threads hold their rows for that moment
-- alone, so neither waits for the other's work nor locks them the other way round. What they read is what commits.
CREATE CONSTRAINT TRIGGER "thread_activity_added" AFTER INSERT ON "messages" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.thread_id IS NOT NULL AND NEW.deleted_at IS NULL AND thread_reply_mark(NEW.meta) IS NOT NULL)
  EXECUTE FUNCTION thread_activity_reply();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "thread_activity_changed"
  AFTER UPDATE OF "thread_id", "deleted_at", "meta", "author_user_id", "author_agent_id", "created_at" ON "messages"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN ((OLD.thread_id IS NOT NULL OR NEW.thread_id IS NOT NULL) AND (
    OLD.thread_id IS DISTINCT FROM NEW.thread_id
    OR OLD.created_at <> NEW.created_at
    OR (OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL)
    OR OLD.author_user_id IS DISTINCT FROM NEW.author_user_id
    OR OLD.author_agent_id IS DISTINCT FROM NEW.author_agent_id
    OR thread_reply_mark(OLD.meta) IS DISTINCT FROM thread_reply_mark(NEW.meta)))
  EXECUTE FUNCTION thread_activity_reply();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "thread_activity_removed" AFTER DELETE ON "messages" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.thread_id IS NOT NULL AND OLD.deleted_at IS NULL AND thread_reply_mark(OLD.meta) IS NOT NULL)
  EXECUTE FUNCTION thread_activity_reply();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "thread_activity_root" 
  AFTER UPDATE OF "thread_id", "deleted_at", "meta", "author_user_id", "author_agent_id", "created_at" ON "messages"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (thread_root_gone(OLD.thread_id, OLD.deleted_at, OLD.meta)
      <> thread_root_gone(NEW.thread_id, NEW.deleted_at, NEW.meta)
    OR (NEW.thread_id IS NULL AND (OLD.created_at <> NEW.created_at
      OR OLD.author_user_id IS DISTINCT FROM NEW.author_user_id
      OR OLD.author_agent_id IS DISTINCT FROM NEW.author_agent_id)))
  EXECUTE FUNCTION thread_activity_root();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "thread_activity_root_removed" AFTER DELETE ON "messages" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.thread_id IS NULL) EXECUTE FUNCTION thread_activity_root();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "thread_activity_state" AFTER INSERT OR DELETE ON "threads" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION thread_activity_state();
