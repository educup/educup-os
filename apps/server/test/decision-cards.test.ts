import { afterAll, beforeAll, expect, test } from "bun:test";
import { and, type Database, eq, inArray, isNull, schema, sql } from "@agenteschat/db";
import {
  addChannelMember,
  adjustTeamAgent,
  askAdmins,
  cancelAheadApproval,
  checkTeam,
  confirmCalendarProposal,
  createDashboard,
  createTeam,
  decideApproval,
  decideApprovals,
  decideDashboardProposal,
  denyTeam,
  dismissCalendarProposal,
  insertMessage,
  postTeamCard,
  proposeCalendarEvent,
  proposeDashboardAudience,
  runApprovalNow,
  undoTeam,
} from "@agenteschat/engine";
import { makeAdmin } from "../../../packages/engine/test/fixtures";
import { type FullWorkspace, faultsOf, fullWorkspace, meanwhile, takenBack } from "./full-workspace";
import { createTestServer, type TestServer } from "./harness";

/**
 * The cards a person decides outside the right hand's catalog (which has a test of its own): a team, an event, a board
 * shown to more people, an approval, one approved ahead, and what is asked of an administrator. Each is answered every
 * way it can be, then answered again, by who may not, once it expired, and after what it names was renamed, archived or
 * deleted or its people left; and two answers are given at the same instant. The person always reads one of the app's
 * own refusals: any other error is a 500. Against a real server (`TEST_DATABASE_URL`) the two answers run at once.
 */

/** One card: how it is answered, how it runs out, and what must be true of it whatever was answered. */
interface Card {
  answers: Record<string, (db: Database, as: string) => Promise<unknown>>;
  /** Who answers it; the workspace's owner when absent. */
  by?: string;
  /** Who answers it at the same instant (another administrator when absent). */
  and?: string;
  /** Answers only one of which may ever go through. */
  once: string[];
  /** What can be taken back once an answer went through. */
  after?: string[];
  expire?: (db: Database) => Promise<unknown>;
  /** Throws when the card's answers left something halfway. */
  whole?: (db: Database) => Promise<void>;
}

let t: TestServer;
let w: FullWorkspace;
let generalId = "";
let n = 0;
const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
const pubsub = () => t.adapters.pubsub;

beforeAll(async () => {
  t = await createTestServer({ resolveHost: async () => ["93.184.216.34"] });
  w = await fullWorkspace(t);
  generalId = w.channelId;
  // Lia administers the workspace too: a second person who may answer.
  await makeAdmin(t.db, w.orgId, w.lia);
  for (const userId of [w.lia, w.nina])
    await addChannelMember(t.db, w.owner, w.orgId, generalId, { userId }).catch(() => {});
}, 60_000);
afterAll(() => t?.close());

const run = () => ({
  orgId: w.orgId,
  agentId: w.ctx.agentId,
  runId: w.ctx.runId as string,
  channelId: generalId,
  threadRootId: w.messageId,
  triggerMessageId: w.messageId,
});

const one = <T>(rows: T[]): T => {
  if (!rows[0]) throw new Error("nothing was inserted");
  return rows[0];
};

// ── The cards ────────────────────────────────────────────────────────────────

const team =
  (channels: (string | undefined)[]) =>
  async (db: Database): Promise<Card> => {
    const id = ++n;
    const handles = channels.map((_, i) => `team-${id}-${i}`);
    const params = await checkTeam(
      { db },
      { orgId: w.orgId, channelId: generalId, personId: w.owner },
      {
        lead: "A team",
        agents: channels.map((channel, i) => ({
          name: `Agent ${i}`,
          handle: handles[i],
          role: "Support",
          line: "Answers people",
          look: { color: "teal", eyes: "happy" },
          ...(channel ? { channel: channel === "new" ? `room-${id}` : channel } : {}),
          routines: [{ schedule: "0 9 * * 1-5", prompt: "Sum up", title: "Daily" }],
          first_task: "Say hi",
        })),
        skills: [{ title: "Tone", line: "How we write", instructions: "Be brief.", agents: [handles[0]] }],
      },
    );
    const at = { orgId: w.orgId, channelId: generalId, threadId: null, agentId: w.ctx.agentId, runId: w.ctx.runId };
    const message = await postTeamCard({ db }, { ...at, hop: 0 }, params, w.owner);
    const deps = (d: Database) => ({ db: d, pubsub: pubsub() });
    const cardOf = async (d: Database) => {
      const [row] = await d.select().from(schema.messages).where(eq(schema.messages.id, message.id));
      return row?.meta.actionCard as { state: string; created?: { agentIds: string[] } } | undefined;
    };
    return {
      answers: {
        create: async (d, as) => {
          const { card } = await createTeam(deps(d), as, w.orgId, message.id);
          // A step that failed is kept on the card: one of its own reasons, never "something went wrong".
          if (card.error?.status === 500) throw new Error(`the card says a fault at ${card.error.step}`);
          if (card.error) throw Object.assign(new Error(card.error.reason), { refused: true });
        },
        deny: (d, as) => denyTeam(deps(d), as, w.orgId, message.id),
        "adjust its name": (d, as) =>
          adjustTeamAgent(deps(d), as, w.orgId, message.id, handles[0] as string, { name: "Renamed" }),
        "adjust its channel": (d, as) =>
          adjustTeamAgent(deps(d), as, w.orgId, message.id, handles[0] as string, { channel: "first" }),
        undo: (d, as) => undoTeam(deps(d), as, w.orgId, message.id),
      },
      once: ["create", "deny"],
      after: ["undo"],
      expire: (d) =>
        d
          .update(schema.messages)
          .set({
            meta: sql`jsonb_set(${schema.messages.meta}, '{actionCard,expiresAt}', to_jsonb(${inDays(-1)}::text))`,
          })
          .where(eq(schema.messages.id, message.id)),
      whole: async (d) => {
        const card = await cardOf(d);
        const made = await d
          .select({ id: schema.agents.id })
          .from(schema.agents)
          .where(and(inArray(schema.agents.handle, handles), isNull(schema.agents.archivedAt)));
        if (card?.state === "creating") throw new Error("the card says it is still being made");
        if (card?.state === "created" ? made.length !== handles.length : made.length > 0)
          throw new Error(`the card says ${card?.state} with ${made.length} agents`);
      },
    };
  };

const event =
  (more: { recurrence?: { freq: "weekly"; byWeekday: string[] } } = {}) =>
  async (db: Database): Promise<Card> => {
    const title = `Event ${++n}`;
    const p = await proposeCalendarEvent({ db }, run(), {
      title,
      start: inDays(2),
      end: inDays(2.1),
      participants: [
        { type: "person", id: w.lia },
        { type: "agent", id: w.agentId },
      ],
      ...(more as object),
    });
    const deps = (d: Database) => ({ db: d, pubsub: pubsub() });
    return {
      answers: {
        confirm: (d, as) => confirmCalendarProposal(deps(d), as, w.orgId, p.id),
        dismiss: (d, as) => dismissCalendarProposal(deps(d), as, w.orgId, p.id),
      },
      once: ["confirm", "dismiss"],
      whole: async (d) => {
        const [row] = await d.select().from(schema.calendarProposals).where(eq(schema.calendarProposals.id, p.id));
        const events = await d.select().from(schema.calendarEvents).where(eq(schema.calendarEvents.title, title));
        if (events.length !== (row?.status === "confirmed" ? 1 : 0))
          throw new Error(`the proposal is ${row?.status} with ${events.length} events`);
      },
    };
  };

const board =
  (audience: "workspace" | "roles") =>
  async (db: Database): Promise<Card> => {
    const deps = (d: Database) => ({ db: d, pubsub: pubsub() });
    const made = await createDashboard(deps(db), w.owner, w.orgId, {
      title: `Board ${++n}`,
      audience: "private",
      editPolicy: "owner",
    });
    const [role] = await db.select().from(schema.orgRoles).where(eq(schema.orgRoles.name, "First"));
    await proposeDashboardAudience(deps(db), {
      orgId: w.orgId,
      dashboardId: made.id,
      agentId: w.agentId,
      runId: w.ctx.runId,
      audience,
      roleIds: role ? [role.id] : [],
      why: "The team asks for it",
    });
    return {
      answers: {
        publish: (d, as) => decideDashboardProposal(deps(d), as, w.orgId, made.id, "publish"),
        keep: (d, as) => decideDashboardProposal(deps(d), as, w.orgId, made.id, "keep"),
      },
      once: ["publish", "keep"],
      // Its owner alone, on two devices.
      and: w.owner,
    };
  };

const approval =
  (kind: "plain" | "for good" | "ahead" | "behind another" | "from a past run") =>
  async (db: Database): Promise<Card> => {
    const values = {
      orgId: w.orgId,
      agentId: w.agentId,
      channelId: generalId,
      threadRootId: w.messageId,
      toolUseId: `tool-${++n}`,
      tool: "close_ticket",
      scope: "desk:write",
      params: { ticket_id: `T-${n}` },
      actionHash: `hash-${n}`,
      title: "Close it",
      requestedByUserId: w.owner,
      expiresAt: new Date(inDays(1)),
    };
    const [asking] = await db
      .select()
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.id, w.ctx.runId as string));
    const words = await insertMessage(db, {
      orgId: w.orgId,
      channelId: generalId,
      author: { type: "person", userId: w.owner },
      body: "Close the ticket",
    });
    const runRow = one(
      await db
        .insert(schema.agentRuns)
        .values({
          ...(asking as NonNullable<typeof asking>),
          id: crypto.randomUUID(),
          agentId: w.agentId,
          triggerMessageId: words.id,
          status: "waiting_approval",
        })
        .returning(),
    );
    const first = kind === "behind another" ? one(await db.insert(schema.approvals).values(values).returning()) : null;
    const row = one(
      await db
        .insert(schema.approvals)
        .values({
          ...values,
          runId: kind === "from a past run" ? null : runRow.id,
          toolUseId: `tool-${n}-asked`,
          ...(kind === "for good" ? { approveAlways: { tool: `close_ticket_${n}`, actions: [] } } : {}),
          ...(kind === "ahead" ? { routineId: w.routineId, runAt: new Date(inDays(0.5)) } : {}),
          ...(first ? { afterIds: [first.id] } : {}),
        })
        .returning(),
    );
    const deps = (d: Database) => ({ db: d, pubsub: pubsub() });
    const decide = (input: Parameters<typeof decideApproval>[4]) => (d: Database, as: string) =>
      decideApproval(deps(d), as, w.orgId, row.id, input);
    /** Several at once leaves out what it can't decide: none decided is this one refused. */
    const together = (decision: "approve" | "refuse") => async (d: Database, as: string) => {
      const { approvals } = await decideApprovals(deps(d), as, w.orgId, { ids: [row.id], decision, via: w.messageId });
      if (approvals.length === 0) throw Object.assign(new Error("already decided"), { refused: true });
    };
    return {
      answers: {
        approve: decide({ decision: "approve", via: w.messageId }),
        refuse: decide({ decision: "refuse", reason: "Not now" }),
        "approve for good": decide({ decision: "approve", always: true }),
        "approve together": together("approve"),
        "refuse together": together("refuse"),
        cancel: (d, as) => cancelAheadApproval(deps(d), as, w.orgId, row.id),
        "run now": (d, as) => runApprovalNow(deps(d), as, w.orgId, row.id),
      },
      once: ["approve", "refuse", "approve for good", "approve together", "refuse together"],
      after: ["cancel", "run now"],
      expire: (d) =>
        d
          .update(schema.approvals)
          .set({ expiresAt: new Date(inDays(-1)) })
          .where(eq(schema.approvals.id, row.id)),
    };
  };

const adminAsk = async (db: Database): Promise<Card> => {
  const [room] = await db.select().from(schema.channels).where(eq(schema.channels.name, "second"));
  const card = await insertMessage(db, {
    orgId: w.orgId,
    channelId: generalId,
    author: { type: "agent", agentId: w.agentId, runId: null, hop: 0, stretchId: null },
    body: "Connect it",
    meta: { actionCard: { kind: "connect_app", params: { url: "https://desk.example.com/mcp" }, state: "pending" } },
  });
  const ask = (what: Parameters<typeof askAdmins>[3]) => (d: Database, as: string) =>
    askAdmins({ db: d, pubsub: pubsub() }, as, w.orgId, what);
  return {
    answers: {
      "an agent in a channel": ask({ what: "channel_agent", channelId: room?.id ?? "", agentId: w.agentId }),
      "to create agents": ask({ what: "create_agents" }),
      "a webhook": ask({ what: "webhook", provider: "github" }),
      "a voice": ask({ what: "voice" }),
      "a connection": ask({ what: "connector", messageId: card.id }),
      "a connection of no card": ask({ what: "connector", messageId: w.messageId }),
    },
    once: [],
    by: w.nina,
  };
};

const CARDS: Record<string, (db: Database) => Promise<Card>> = {
  "a team in a new, an old and an archived channel": team(["new", "second", "trashed"]),
  "a team with no channels": team([undefined, undefined]),
  "an event": event(),
  "an event that repeats": event({ recurrence: { freq: "weekly", byWeekday: ["MO"] } }),
  "a board for everyone": board("workspace"),
  "a board for a role": board("roles"),
  "an approval": approval("plain"),
  "an approval for good": approval("for good"),
  "an approval ahead": approval("ahead"),
  "an approval behind another": approval("behind another"),
  "an approval whose run is gone": approval("from a past run"),
  "what is asked of an administrator": adminAsk,
};

/** The app's own refusal kept on a card, or a list that decided nothing: said to the person, no fault. */
const said = (run: () => Promise<unknown>) => async () => {
  try {
    await run();
  } catch (error) {
    if (!(error as { refused?: boolean }).refused) throw error;
    const { ConflictError } = await import("@agenteschat/engine");
    throw new ConflictError((error as Error).message);
  }
};

for (const [name, make] of Object.entries(CARDS)) {
  test(`${name}: answering it works or says why not, whatever happened meanwhile`, async () => {
    const { goes, said: faults } = faultsOf();
    const names = Object.keys((await cardOnSeed(make)).answers);
    const went = new Set<string>();
    const tries = (db: Database, card: Card, answer: string, step: string, as = card.by ?? w.owner) =>
      goes(
        answer,
        step,
        said(() => (card.answers[answer] as Card["answers"][string])(db, as)),
      );
    for (const answer of names) {
      await takenBack(t.db, async (db) => {
        const card = await make(db);
        for (const [who, as] of Object.entries({ "who may not": w.nina, "another administrator": w.lia, nobody: "x" }))
          await takenBack(db, (tx) => tries(tx, card, answer, `as ${who}`, as));
        if (card.expire)
          await takenBack(db, async (tx) => {
            await card.expire?.(tx);
            await tries(tx, card, answer, "expired");
          });
        // Of an answer that only takes another back, what matters comes after that other.
        const first = card.after?.includes(answer) ? card.once[0] : undefined;
        if (first) await tries(db, card, first, "first");
        for (const [what, change] of Object.entries(meanwhile(w)))
          await takenBack(db, async (tx) => {
            await change(tx);
            await tries(tx, card, answer, `after ${what}`);
          });
        if (!(await tries(db, card, answer, "answer"))) return;
        went.add(answer);
        await card.whole?.(db);
        for (const again of names)
          await takenBack(db, async (tx) => {
            const ok = await tries(tx, card, again, `after ${answer}`);
            if (ok && card.once.includes(answer) && card.once.includes(again))
              throw new Error(`${again} went through after ${answer}`);
          });
      });
    }
    expect(faults()).toEqual([]);
    expect([...went].length).toBeGreaterThan(0);
  }, 60_000);

  test(`${name}: two answers at the same instant, one goes through`, async () => {
    const { goes, said: faults } = faultsOf();
    const wrong: string[] = [];
    const { answers, once } = await cardOnSeed(make);
    const names = Object.keys(answers);
    for (const [i, a] of names.entries())
      for (const b of names.slice(i)) {
        const card = await make(t.db);
        const both = await Promise.all(
          (
            [
              [a, card.by ?? w.owner],
              [b, card.and ?? card.by ?? w.lia],
            ] as const
          ).map(([answer, as]) =>
            goes(
              answer,
              `with ${answer === a ? b : a} at once`,
              said(() => (card.answers[answer] as Card["answers"][string])(t.db, as)),
            ),
          ),
        );
        if (both[0] && both[1] && once.includes(a) && once.includes(b)) wrong.push(`${a} and ${b} both went through`);
        await card.whole?.(t.db).catch((e: Error) => wrong.push(`${a} and ${b}: ${e.message}`));
      }
    expect(faults()).toEqual([]);
    expect(wrong).toEqual([]);
  }, 60_000);
}

/** What a card offers, made and taken back. */
async function cardOnSeed(make: (db: Database) => Promise<Card>): Promise<Card> {
  let card: Card | undefined;
  await takenBack(t.db, async (db) => {
    card = await make(db);
  });
  if (!card) throw new Error("no card");
  return card;
}
