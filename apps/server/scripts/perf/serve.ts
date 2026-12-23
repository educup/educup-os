/**
 * The bench's own server (scripts/ui-bench.ts): the one `agentes-server` runs, on a seeded folder (seed.ts), with one
 * module more that lets the process that started it make things happen in the workspace while the app is open. It asks
 * over the IPC channel `Bun.spawn` gives a child, never over the network, and nothing shipped imports this file.
 *
 *   { id, post: {...} }     a message, written and told as the server does for any other (`insertMessage`,
 *                           `publishMessageCreated`); no agent wakes up for it. Answers with its id.
 *   { id, events: [...] }   channel events as they are, on the server's own bus (an agent at work).
 *   { id, status: {...} }   an agent started, moved on or ended: the workspace hears it as from a run's.
 *
 * Every ask is answered with { id, ok } or { id, error }.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pgliteUrl, sql } from "@agenteschat/db";
import {
  announceAgentStatus,
  type ChannelEvent,
  insertMessage,
  type MessageAuthor,
  messageView,
  publishChannelEvent,
  publishMessageCreated,
} from "@agenteschat/engine";
import type { AgentesModule, ModuleContext } from "@agenteschat/modules";
import { envEntries } from "@agenteschat/setup/src/lib";
import { startServer } from "../../src/start";

export interface BenchPost {
  orgId: string;
  channelId: string;
  threadId?: string | null;
  /** Who says it: one of the two. */
  agentId?: string;
  userId?: string;
  body: string;
  /** The live run this reply ends, as the event names it (the run itself is made up, so the row holds none). */
  runId?: string;
}
export type BenchAsk = { id: number } & (
  | { post: BenchPost }
  | { events: ChannelEvent[] }
  | { status: { orgId: string; agentId: string } }
);
export type BenchAnswer = { id: number; ok?: string; error?: string } | { ready: true };

async function answer(ctx: ModuleContext, ask: BenchAsk): Promise<string> {
  const { pubsub } = ctx.adapters;
  if ("events" in ask) {
    for (const event of ask.events) await publishChannelEvent(pubsub, event);
    return "";
  }
  if ("status" in ask) {
    await announceAgentStatus(ctx.db, pubsub, ask.status.orgId, ask.status.agentId);
    return "";
  }
  const { orgId, channelId, threadId, agentId, userId, body, runId } = ask.post;
  const author: MessageAuthor = agentId
    ? { type: "agent", agentId, runId: null, hop: 0, stretchId: null }
    : { type: "person", userId: userId ?? "" };
  const posted = await ctx.db.transaction(async (tx) => {
    const message = await insertMessage(tx, { orgId, channelId, threadId: threadId ?? null, author, body });
    await tx.execute(sql`delete from outbox where kind = 'message.posted' and payload ->> 'messageId' = ${message.id}`);
    return message;
  });
  await publishMessageCreated(pubsub, { ...messageView(posted), ...(runId ? { agentRunId: runId } : {}) });
  return posted.id;
}

const bench: AgentesModule = {
  name: "ui-bench",
  onStart(ctx) {
    const tell = (said: BenchAnswer) => process.send?.(said);
    process.on("message", (ask: BenchAsk) => {
      answer(ctx, ask).then(
        (ok) => tell({ id: ask.id, ok }),
        (error: unknown) => tell({ id: ask.id, error: String(error) }),
      );
    });
    tell({ ready: true });
  },
};

const dir = process.argv[2];
if (!dir || !process.send) {
  console.error("started by scripts/ui-bench.ts, on a copy of a seeded folder");
  process.exit(2);
}
// The settings `agentes-server` gives a folder (native.ts `nativeEnv`).
const env = process.env;
for (const [key, value] of envEntries(readFileSync(join(dir, ".env"), "utf8"))) env[key] ??= value;
Object.assign(env, {
  INSTALL_MODE: "native",
  DATABASE_URL: pgliteUrl(join(resolve(dir), "db")),
  OUTBOX_MAX_IN_FLIGHT: "16",
  OUTBOX_QUICK_SLOTS: "4",
  FILES_DIR: join(resolve(dir), "files"),
  HOST: "127.0.0.1",
  NODE_ENV: "production",
});
// The bench gone, however it ended, the server goes too.
process.on("disconnect", () => process.emit("SIGTERM"));
await startServer({ edition: "selfhost", ownHostsOnly: true, modules: [bench] });
