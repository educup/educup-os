import { afterAll, beforeAll, expect, test } from "bun:test";
import { type Database, eq, schema } from "@agenteschat/db";
import {
  createAgent,
  decideProposal,
  getAgent,
  revertSettings,
  type SettingField,
  settingLines,
  settingsRows,
} from "@agenteschat/engine";
import { type FullWorkspace, faultsOf, fullWorkspace, meanwhile, takenBack } from "./full-workspace";
import { createTestServer, type TestServer } from "./harness";

/**
 * Every setting an agent's change card carries, applied with values that work, that say nothing and that name nothing,
 * then undone and redone, also after what it names went away and by someone who may not: the app's own refusals, never a
 * fault. `VALUES` is typed by the settings, so a new one doesn't compile until it is tried here.
 */

let t: TestServer;
let w: FullWorkspace;
let VALUES: Record<SettingField, unknown[]>;
const NOWHERE = "00000000-0000-4000-8000-000000000000";
/** What a line is about besides its agent. */
let on: Partial<Record<SettingField, { channelId?: string; skillId?: string }[]>> = {};

beforeAll(async () => {
  t = await createTestServer({ resolveHost: async () => ["93.184.216.34"] });
  w = await fullWorkspace(t);
  const { db } = t;
  const [role] = await db.select().from(schema.orgRoles).where(eq(schema.orgRoles.name, "First"));
  const [skill] = await db.select().from(schema.skills).where(eq(schema.skills.name, "first"));
  const [room] = await db.select().from(schema.channels).where(eq(schema.channels.name, "second"));
  const [account] = await db.select().from(schema.machineAccounts);
  const boss = await createAgent(
    db,
    w.owner,
    w.orgId,
    { name: "Boss", handle: "boss", role: "Lead", instructions: "Lead." },
    { model: "claude-sonnet-5-5" },
  );
  VALUES = {
    name: ["Renamed", "Ops", "", " ", "x".repeat(300)],
    look: [{ color: "teal", eyes: "happy" }, { color: "nothing" }, {}],
    model: ["claude-haiku-5-5", "auto", "", "nothing-4", null],
    effort: ["high", "auto", "huge", null],
    budget: [10, 5_000_000_000, 0, null, 1e21],
    owner: [w.lia, w.nina, "", null, "nobody"],
    owner_role: [
      { userId: null, roleId: role?.id ?? "" },
      { userId: null, roleId: NOWHERE },
    ],
    editors: [
      { userIds: [w.lia], roleIds: [role?.id ?? ""] },
      { userIds: [], roleIds: [] },
      { userIds: ["nobody"], roleIds: [NOWHERE] },
    ],
    media_replies: [true, false],
    learns_skills: [true, false],
    archive: [true, false],
    delete: [true],
    audience: [
      { mode: "roles", roleIds: [role?.id ?? ""], userIds: [] },
      { mode: "people", roleIds: [], userIds: [w.lia] },
      { mode: "owner", roleIds: [], userIds: [] },
      { mode: "roles", roleIds: [], userIds: [] },
    ],
    channel_add: [true, false],
    channel_remove: [null],
    reply_mode: [true, false],
    skill: [true, false],
    group: ["First", "Second", "", "Nowhere", null],
    reports_to: [boss.id, w.agentId, NOWHERE, null],
    handle: ["renamed", "ops", "", "Não Vale"],
    ai_account: [
      { brain: "claude_code", accountId: account?.id ?? null },
      { brain: "claude_code", accountId: NOWHERE },
      { brain: "model", accountId: null },
    ],
  };
  on = {
    channel_add: [{ channelId: room?.id }, { channelId: w.channelId }, { channelId: NOWHERE }],
    channel_remove: [{ channelId: w.channelId }, { channelId: NOWHERE }],
    reply_mode: [{ channelId: w.channelId }],
    skill: [{ skillId: skill?.id }, { skillId: NOWHERE }],
  };
}, 30_000);
afterAll(() => t?.close());

const FIELDS: SettingField[] = [
  "name",
  "look",
  "model",
  "effort",
  "budget",
  "owner",
  "owner_role",
  "editors",
  "media_replies",
  "learns_skills",
  "archive",
  "delete",
  "audience",
  "channel_add",
  "channel_remove",
  "reply_mode",
  "skill",
  "group",
  "reports_to",
  "handle",
  "ai_account",
];

for (const field of FIELDS)
  test(`${field}: whatever its card says, applying it works or says why not`, async () => {
    const { goes, said } = faultsOf();
    let tried = false;
    const pubsub = t.adapters.pubsub;
    /** The card's row for this change, as `propose_settings_change` writes it; null when it was refused there. */
    const propose = async (db: Database, to: unknown, extra: object) => {
      const agent = await getAgent(db, w.orgId, w.agentId);
      if (!agent) throw new Error("no agent");
      const { lines } = await settingLines(db, w.orgId, w.owner, agent, [{ field, to, ...extra }]);
      const [row] = settingsRows(lines);
      if (!row) return null;
      const [p] = await db
        .insert(schema.contextProposals)
        .values({
          ...row,
          orgId: w.orgId,
          target: "agent_settings",
          agentId: w.agentId,
          proposedByAgentId: w.ctx.agentId,
          requestedByUserId: w.owner,
          proposedText: "",
          diff: "",
          rationale: "",
        })
        .returning();
      return p ?? null;
    };
    const accept = (db: Database, id: string, as = w.owner) =>
      decideProposal(db, as, w.orgId, id, "accept", { pubsub, deletion: { hub: null } });
    const receiptOf = (p: { settings: unknown }) =>
      ({ orgId: w.orgId, targetId: w.agentId, before: null, params: { lines: p.settings } }) as never;
    const back = async (db: Database, what: string, step: string, p: { settings: unknown }) => {
      const revert = (direction: "undo" | "redo") => () =>
        revertSettings({ db, pubsub }, receiptOf(p), w.owner, direction, () => new Error("changed since"));
      const goesBack = (name: string, direction: "undo" | "redo") =>
        goes(what, `${name}${step}`, () =>
          revert(direction)().catch((error: Error) => {
            if (error.message !== "changed since") throw error;
          }),
        );
      if (field === "delete") return;
      if (await goesBack("undo", "undo")) await goesBack("redo", "redo");
    };
    for (const extra of on[field] ?? [{}])
      for (const to of VALUES[field]) {
        const what = `${field} ${JSON.stringify({ to, ...extra })}`;
        await takenBack(t.db, async (db) => {
          let p: Awaited<ReturnType<typeof propose>> = null;
          await goes(what, "propose", async () => {
            p = await propose(db, to, extra);
          });
          const row = p as { id: string; settings: unknown } | null;
          if (!row) return;
          await takenBack(db, (tx) => goes(what, "apply as someone who may not", () => accept(tx, row.id, w.nina)));
          for (const [name, change] of Object.entries(meanwhile(w)))
            await takenBack(db, async (tx) => {
              await takenBack(tx, async (then) => {
                await change(then);
                await goes(what, `apply after ${name}`, () => accept(then, row.id));
              });
              if (field === "delete" || !(await goes(what, "apply", () => accept(tx, row.id)))) return;
              tried = true;
              await change(tx);
              await back(tx, what, ` after ${name}`, row);
            });
          if (!(await goes(what, "apply", () => accept(db, row.id)))) return;
          tried = true;
          expect(await goes(what, "apply it twice", () => accept(db, row.id))).toBe(false);
          await back(db, what, "", row);
        });
      }
    expect(said()).toEqual([]);
    // Applied at least once: else it needs a value that works in `VALUES`.
    expect(tried).toBe(true);
  }, 60_000);
