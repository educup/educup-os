-- Operators can prebuild per partition and attach before the upgrade (see 0285).
CREATE INDEX IF NOT EXISTS "messages_author_thread" ON "messages" USING btree ("author_user_id","thread_id") WHERE "messages"."thread_id" is not null;
