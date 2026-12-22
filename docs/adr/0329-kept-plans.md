# 0329. The plans of repeated reads are kept

This adds to ADR 0005 (PostgreSQL is the only required dependency) how the server sends it what it reads most.

## Context

Drizzle sends every statement unnamed, and PostgreSQL plans an unnamed statement from scratch on every call. Most of what the apps read is a long statement full of permission checks over few rows. On a workspace of 12,000 messages, planning was 95% of the database's time over the reads the web app makes: the threads list took 22 ms to plan and 4 to run, the channel list 10 and 2. An index can't help there, and a shorter statement only a little.

A named statement keeps its plan, but with its connection alone. PostgreSQL also plans it for its values five times before it weighs a general plan. On a pool of 20 connections that is a hundred plannings before a read is cheap, again each time a connection is replaced (within the hour), and every plan held 20 times in memory.

## Decision

Four of the pool's connections (`LANE_CONNECTIONS`, out of `DATABASE_POOL_MAX`, never on top of it) are for reads whose plan is kept (`packages/db/src/kept-plans.ts`). Everything else goes through the pool as before.

- **What is kept.** A read this process sent three times lately, by its exact text: `select` or `with`, nothing written, no lock, no session setting. At most 300 at once, chosen again every hour. No query says so itself.
- **Where it goes.** To the connection that ran it most, where its plan is. If the reads before it would take over 25 ms, to another of the four, and then to the pool, planned as before. So no read waits long, and one that turns out slow (over 100 ms on average) stops being kept, as its plan isn't what it waits for.
- **Which plan.** PostgreSQL's own choice (`plan_cache_mode` stays `auto`): the general plan only where it doesn't cost more than the ones made for the values. A changed table or new statistics plan it again.
- **Transactions** keep their own connection.

## Consequences

A plan takes 20 KB to 1 MB of its connection's memory. The four together held 20 to 40 MB on that workspace.

A pool under 10 connections has no such connections, and neither does the built-in database (native mode), which plans every call as before. A connection pooler in transaction mode has to support named statements (PgBouncer 1.21 and later, with `max_prepared_statements`); `?prepare=false` in `DATABASE_URL` turns this off.

A statement with a list written out (`in ($1, $2, …)`) is another statement for each length. One read often is worth writing as `= any($1)`.
