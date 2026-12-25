# 0003. Tests run on in-memory PGlite with pgvector

- Status: Accepted
- Date: 2026-10-14

## Decision

- Tests use PGlite (PostgreSQL in WebAssembly) in memory via `packages/db/test/pglite.ts` (`createTestDatabase`), with all migrations applied and the pgvector extension loaded (`@electric-sql/pglite-pgvector`).
- `bun test` needs nothing but Bun: no Docker, no local Postgres, no `.env`. `testConfig()` supplies a fixed test secret.
- Setting `TEST_DATABASE_URL` runs the same suite against a real PostgreSQL server (one throw-away database per test).
- No network and no model calls in tests: the model provider is an interface with a fake (`@agenteschat/providers/testing`). In-memory adapters stand in for pub/sub, presence and rate limiting; the Postgres LISTEN/NOTIFY pub/sub is tested on PGlite directly.
- Code depends on the driver-agnostic `Database` type.

## Consequences

- PGlite versions are pinned exactly (`@electric-sql/pglite` 0.5.8 with `pglite-pgvector` 0.0.9, whose peer dependency requires that exact version). Upgrade them together.
- Each test file creates fresh databases, loaded from a template migrated once and kept in a temporary file named after the migrations (so test files running in separate processes share it). Within a file, a closed database is put back byte for byte as it started and serves the next test (`packages/db/test/engine-snapshot.ts`, which reads PGlite's internals: run its test when upgrading PGlite). Shared fixtures (`packages/engine/test/fixtures.ts`, `apps/server/test/harness.ts`) keep tests short.
- Raw SQL results differ by driver (array vs `{ rows }`); use `rowsOf()` from `@agenteschat/db`.

## Addendum 2026-12-23: never outside the transaction that waits

The built-in database has one connection, and a pool runs out when each of its connections waits for one more. So code inside a transaction never waits for work that needs a connection of its own: a query through the `db` it closed over instead of its `tx`, or a read someone else started outside it and shares.

- A query sent past the open transaction its caller runs in fails in tests, at once and again as the database closes, whoever caught it (`refuseOutside` in `packages/db/test/pglite.ts`). Before, such a test hung until its time ran out, and one that nobody wrote froze the server.
- A shared read is not seen by that check, since the one waited for was started by somebody else. Whatever shares a read (`TtlCache`, `onceInRead`, `messageRoot`) reads on its own when `inTransaction()`.
- Should one still get through, the built-in database ends a transaction that sends nothing for `DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS`, as Postgres does: it is rolled back, its caller gets an error that names where it began, and everyone else goes on.
