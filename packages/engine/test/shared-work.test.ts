import { expect, test } from "bun:test";
import { join } from "node:path";
import { Glob } from "bun";

/**
 * Work one caller started and others wait for (a map of promises kept by the process). Waited for inside a transaction,
 * it may need the very connection the transaction holds: with the built-in database, whose only one it is, the whole
 * server stopped for good (ADR 0003, addendum of 2026-12-23). `refuseOutside` can't see it, since the one who asks the
 * database isn't the one who waits. So each says here why nobody waits for it there; `TtlCache` and `onceInRead` answer
 * by themselves, and new shared reads go through them.
 */
const REVIEWED: Record<string, string> = {
  "packages/engine/src/configuration/local.ts verifiedListings":
    "the runner probe and reconciliation are skipped inside a transaction (inTransaction)",
  "packages/engine/src/authority.ts walking": "inside a transaction each walk is its own (`inTransaction`)",
  "packages/engine/src/router-plan.ts fallbackOf": "kept by the handle that reads: a transaction's is its own",
  "packages/engine/src/web-push.ts loading": "a push's own send and a route, outside any transaction",
  "packages/engine/src/desktop.ts capturing": "a route, outside any transaction",
  "packages/engine/src/connectors/composio.ts toolLists": "the service's answer: no database in it",
  "packages/engine/src/credentials.ts listingNow": "the model pickers' list, read outside any transaction",
  "packages/engine/src/first-agents.ts firstAgentTurns": "routes; each turn opens its transactions inside",
  "packages/engine/src/context/summaries.ts summaryWrites": "a turn and its tool, which call a model: never in one",
  "packages/engine/src/databases/connections.ts clients": "connections to people's own databases, not this one",
  "packages/engine/src/surfaces/pictures.ts drawing": "a drawing: no database in it",
  "packages/engine/src/personal-agents/computer.ts admitted": "waited for before the change opens its transaction",
  "packages/engine/src/connectors/connections.ts refreshing": "a call to a connector, which holds no transaction",
  "packages/engine/src/calls/meeting-google.ts reading":
    "per-meeting calendar refresh starts and completes its own database work outside its callers' transactions",
  "packages/engine/src/coding/links.ts reading":
    "refreshing a linked session is a route or watcher operation outside a transaction",
  "packages/engine/src/coding/sessions.ts syncing": "the coding watcher serializes its own polls outside transactions",
  "packages/engine/src/coding/t3.ts projects":
    "caches the coding provider's project list, with no local database access",
  "packages/engine/src/git/machine.ts syncing": "a tool's own wait, outside any transaction",
  "packages/adapters/src/web-push.ts signingKeys": "a key imported: no database in it",
  "packages/providers/src/vercel.ts endpoints": "the provider's answer: no database in it",
  "apps/server/src/http/thumbnail.ts making": "a route, outside any transaction",
};

test("every piece of work shared by a process says why nobody waits for it inside a transaction", async () => {
  const root = join(import.meta.dir, "../../..");
  const found: string[] = [];
  for (const dir of ["packages/engine/src", "packages/adapters/src", "packages/providers/src", "apps/server/src"])
    for await (const file of new Glob("**/*.ts").scan(join(root, dir))) {
      const text = await Bun.file(join(root, dir, file)).text();
      for (const [, name] of text.matchAll(/^(?:export )?const (\w+)[^=\n]* = new (?:Weak)?Map<[^=\n]*Promise</gm))
        found.push(`${dir}/${file} ${name}`);
    }
  expect(found.sort()).toEqual(Object.keys(REVIEWED).sort());
});
