import { afterAll, beforeAll, expect, test } from "bun:test";
import { createFakeMillionSend, holdEvents } from "@agenteschat/adapters";
import { type Database, eq, schema } from "@agenteschat/db";
import {
  type ActionDeps,
  canonicalJson,
  decideWorkspaceAction,
  insertMessage,
  redoAgentAction,
  setAgentMailServer,
  type ToolContext,
  undoAgentAction,
  validateJson,
  WORKSPACE_ACTIONS,
  type WorkspaceAction,
  type WorkspaceActionCard,
} from "@agenteschat/engine";
import { actionCardDeps } from "../src/routes/app/actions";
import { faultsOf, fullWorkspace, meanwhile, takenBack } from "./full-workspace";
import { createTestServer, type TestServer } from "./harness";

/**
 * Every action of the right hand's catalog, applied from its card with inputs made from its own schema: each optional
 * field alone, all of them, all but one, values that say nothing, names already taken and ids of nothing. Then the same
 * card again, Undo and Redo, all of it also after what the card names was renamed, archived or deleted and by someone
 * who may not. Whatever happens, the person reads one of the app's own refusals: any other error is a 500, "Something
 * went wrong on our side". A new action is covered by being in the catalog; when it needs a value nothing here has,
 * its test fails until `VALUES` has one.
 */

type Input = Record<string, unknown>;
type Schema = { [key: string]: unknown };

let t: TestServer;
let orgId = "";
let owner = "";
let nina = "";
let ctx: ToolContext;
/** What may happen between a card being written and applied, or applied and undone. */
let changes: ReturnType<typeof meanwhile> = {};
/** Values by field, or by `action.field`: the first is one that works. */
let VALUES: Record<string, unknown[]> = {};

const NOWHERE = "00000000-0000-4000-8000-000000000000";
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

beforeAll(async () => {
  t = await createTestServer({ resolveHost: async () => ["93.184.216.34"] });
  // Agents' own email is off on a server without it: its actions then only say so.
  const ms = createFakeMillionSend();
  setAgentMailServer(ms.mail, null, { orgs: null, appHost: "chat.example.net", dns: ms.resolver });
  const w = await fullWorkspace(t);
  ({ orgId, owner, nina, ctx } = w);
  changes = meanwhile(w);
  VALUES = {
    permission: ["post", "computers"],
    role: ["First", "everyone"],
    above: ["Second"],
    below: ["Second"],
    person: ["First Person"],
    lead: ["First Person", ""],
    backup: ["Second Person", ""],
    roles: [["First"]],
    add_roles: [["First"], []],
    remove_roles: [["First"], []],
    audience_roles: [["First"], []],
    channel: ["general", "first"],
    "archive_channel.channel": ["second", "trashed"],
    sector: ["First", ""],
    responsible: ["@dev", "@ops", ""],
    department: ["First"],
    name: ["renamed", "Second", "First"],
    add: [["First Person"], []],
    remove: [["First Person"], []],
    email: ["invited@example.com", "asks@example.com", "new@example.com"],
    "decide_join_request.email": ["asks@example.com"],
    emails: [["new@example.com"], ["new@example.com", "not-an-address"], ["lia@example.com"]],
    timezone: ["Europe/Lisbon", "workspace", "Mars/Olympus"],
    domain: ["example.org", "not a domain"],
    list: [["ada@example.com"], ["@example.com"], ["nobody"]],
    until: [inDays(1), inDays(-1), "tomorrow"],
    start: [inDays(5), "tomorrow"],
    end: [inDays(6), "tomorrow"],
    agent: ["@ops", "@dev"],
    "continue_work.agent": ["@dev"],
    "set_channel_permissions.allow": [["post"]],
    "set_channel_permissions.deny": [["talk_to_agents"]],
    "approve_always.agent": ["@dev"],
    "approve_always.tool": ["close_ticket"],
    "approve_always_off.agent": ["@dev"],
    "approve_always_off.tool": ["open_ticket"],
    agents: [["@dev"], []],
    key: ["First", "Second", "main"],
    plan: ["First"],
    computer: ["First"],
    connection: ["First", "Second"],
    "set_connector_tools.tools": [[{ name: "list_items", class: "read" }], [{ name: "gone", class: "off" }]],
    mailbox: ["first@example.com"],
    send_from: ["first@example.com", "else@example.com", ""],
    "disconnect.name": ["First", "first@example.com"],
    profile: ["First"],
    database: ["First"],
    app: ["First"],
    server: ["first.example.com"],
    page: ["First", "Trashed"],
    file: ["First", "Trashed"],
    skill: ["first"],
    dashboard: ["First"],
    widget: ["First"],
    title: ["Renamed", "Second"],
    folder: ["Notes", "", "a/../b", "//"],
    routine: [w.routineId],
    "routine_webhook.routine": [w.hookedRoutineId],
    approval: [w.approvalId],
    thread: [w.messageId, NOWHERE],
    message: [w.messageId, NOWHERE],
    event: [w.eventId],
    participants: [["@dev"], []],
    number: [1, 2_147_483_648],
    handle: ["chefe", "ops", "@", "não vale"],
    accent: ["#3366ff", "", "blue"],
    kpis: [[{ name: "Orders", routine: "First" }], [{ name: "Orders", widget: "First" }]],
    "stop_kpi.name": ["First"],
  };
});
afterAll(() => {
  setAgentMailServer(null);
  return t?.close();
});

// ── Inputs from a schema ─────────────────────────────────────────────────────

const objectOf = (v: unknown): Schema => (v && typeof v === "object" ? (v as Schema) : {});

/** What to try in one field: values that name something here, and what its type allows that says nothing. */
function valuesOf(action: string, field: string, s: Schema): unknown[] {
  const known = VALUES[`${action}.${field}`] ?? VALUES[field] ?? [];
  if (Array.isArray(s.enum)) return known.length > 0 ? known : s.enum;
  const types = Array.isArray(s.type) ? s.type : [s.type];
  const more: unknown[] = [];
  if (types.includes("null")) more.push(null);
  if (types.includes("boolean")) more.push(true, false);
  if (types.includes("number") || types.includes("integer")) more.push(s.minimum ?? 1, s.maximum ?? 1_000_000);
  if (types.includes("string")) {
    more.push("", " ", "x");
    if (s.minLength === 36) more.push("x".repeat(36));
  }
  if (types.includes("array")) {
    const item = objectOf(s.items);
    more.push([], ...(Array.isArray(item.enum) ? [item.enum.slice(0, 1), item.enum] : []));
    if (item.type === "object") more.push([objectWith(action, item)]);
  }
  return [...known, ...more];
}

const objectWith = (action: string, s: Schema): Input =>
  Object.fromEntries(Object.entries(objectOf(s.properties)).map(([k, v]) => [k, valuesOf(action, k, objectOf(v))[0]]));

/** The inputs to try: for each of its operations, every field alone, all of them and all but one, value by value. */
function inputsOf(a: WorkspaceAction): Input[] {
  const props = Object.entries(objectOf(a.input.properties)).map(([k, v]) => [k, objectOf(v)] as const);
  const required = new Set((a.input.required as string[] | undefined) ?? []);
  const firsts = Object.fromEntries(props.map(([k, s]) => [k, valuesOf(a.id, k, s)[0]]));
  const pick = (keys: string[]) => Object.fromEntries(keys.map((k) => [k, firsts[k]]));
  let bases: Input[] = [pick([...required])];
  for (const [k, s] of props)
    if (required.has(k) && Array.isArray(s.enum))
      bases = bases.flatMap((b) => valuesOf(a.id, k, s).map((v) => ({ ...b, [k]: v })));
  const optional = props.filter(([k]) => !required.has(k)).map(([k]) => k);
  const out: Input[] = [];
  for (const base of bases) {
    const all = { ...base, ...pick(optional) };
    out.push(base, all);
    for (const k of optional) out.push(Object.fromEntries(Object.entries(all).filter(([x]) => x !== k)));
    for (const [k, s] of props) {
      // A choice among equals (a color, an icon) is tried alone, by its first and last.
      const values = valuesOf(a.id, k, s);
      const choice = Array.isArray(s.enum);
      for (const v of choice ? [values[0], values.at(-1)] : values) out.push({ ...base, [k]: v });
      if (!choice) for (const v of values.slice(1)) out.push({ ...all, [k]: v });
    }
  }
  const valid = out.filter((input) => validateJson(a.input, input).length === 0);
  return [...new Map(valid.map((input) => [canonicalJson(input), input])).values()];
}

// ── Trying one ───────────────────────────────────────────────────────────────

/** Runs `body` on the workspace as it was seeded, and leaves it so. */
const onSeed = (body: (db: Database) => Promise<unknown>) => takenBack(t.db, body);

async function post(db: Database, a: WorkspaceAction, resolved: { input: Input; words: Record<string, string> }) {
  const card: WorkspaceActionCard = {
    kind: "workspace_action",
    forUserId: owner,
    params: { action: a.id, input: resolved.input, words: resolved.words, needs: a.needs, why: "" },
    state: "pending",
    decidedByUserId: null,
    decidedAt: null,
  };
  const message = await insertMessage(db, {
    orgId,
    channelId: ctx.channelId,
    author: { type: "agent", agentId: ctx.agentId, runId: ctx.runId, hop: 0 },
    body: "Proposed",
    meta: { actionCard: card },
  });
  return message.id;
}

const { faults, goes, said } = faultsOf();

/** A computer that is on and does as it is told. */
const hub = {
  status: async () => ({ online: true }),
  call: async (_id: string, req: { op: string; paused?: boolean; until?: string | null; by?: string }) =>
    req.op === "pause.set" ? { paused: { paused: req.paused, until: req.until ?? null, by: req.by } } : {},
} as unknown as NonNullable<ActionDeps["hub"]>;
const depsOn = (db: Database): ActionDeps => {
  const deps = actionCardDeps(t.services);
  // onSeed rolls the outer transaction back. A successful inner savepoint must not notify
  // live subscribers (including the machine hub) of a change that will never commit.
  const { pubsub } = holdEvents(deps.pubsub);
  return { ...deps, db, hub, pubsub, services: { ...deps.services, hub } };
};

const apply = (db: Database, a: WorkspaceAction, id: string, as = owner) =>
  decideWorkspaceAction(depsOn(db), as, orgId, id, "apply", a.id);

/** Undo, Redo and Undo again of what the card did. */
async function backAndForth(db: Database, what: string, step: string, messageId: string) {
  const [receipt] = await db.select().from(schema.agentActions).where(eq(schema.agentActions.messageId, messageId));
  if (!receipt || receipt.undoableUntil.getTime() <= Date.now()) return;
  const deps = depsOn(db);
  if (!(await goes(what, `undo${step}`, () => undoAgentAction(deps, owner, orgId, receipt.id)))) return;
  if (!(await goes(what, `redo${step}`, () => redoAgentAction(deps, owner, orgId, receipt.id)))) return;
  await goes(what, `undo again${step}`, () => undoAgentAction(deps, owner, orgId, receipt.id));
}

const applied = new Set<string>();

type Card = { input: Input; words: Record<string, string> };

async function tryAction(a: WorkspaceAction) {
  const seen = new Set<string>();
  // Of each operation, the card that carries most: what changes meanwhile matters by what the card names.
  const fullest = new Map<unknown, [string, Card]>();
  const size = (card: Card) => Object.keys(card.input).length;
  for (const input of inputsOf(a)) {
    const what = `${a.id} ${JSON.stringify(input)}`;
    let resolved: Card | string = "";
    await goes(what, "propose", async () => {
      resolved = await a.resolve(ctx, owner, input);
    });
    if (typeof resolved === "string") continue;
    const card = resolved as Card;
    const key = canonicalJson(card.input);
    if (seen.has(key)) continue;
    seen.add(key);
    await onSeed(async (db) => {
      const id = await post(db, a, card);
      if (!(await goes(what, "apply", () => apply(db, a, id)))) return;
      applied.add(a.id);
      const { op } = card.input;
      const known = fullest.get(op);
      if (!known || size(card) > size(known[1])) fullest.set(op, [what, card]);
      expect(await goes(what, "apply the same card twice", () => apply(db, a, id))).toBe(false);
      const again = await post(db, a, card);
      await takenBack(db, (tx) => goes(what, "apply it when it already is like that", () => apply(tx, a, again)));
      await backAndForth(db, what, "", id);
    });
  }
  for (const [what, card] of fullest.values()) {
    await onSeed(async (db) => {
      const id = await post(db, a, card);
      await goes(what, "apply as someone who may not", () => apply(db, a, id, nina));
    });
    for (const [name, change] of Object.entries(changes)) {
      await onSeed(async (db) => {
        const id = await post(db, a, card);
        await takenBack(db, async (tx) => {
          await change(tx);
          await goes(what, `apply after ${name}`, () => apply(tx, a, id));
        });
        await apply(db, a, id);
        await change(db);
        await backAndForth(db, what, ` after ${name}`, id);
      });
    }
  }
}

for (const a of WORKSPACE_ACTIONS)
  test(`${a.id}: whatever its card carries, applying it works or says why not`, async () => {
    faults.clear();
    await tryAction(a);
    expect(said()).toEqual([]);
    // Applied at least once: else it needs a value of its own in `VALUES`.
    expect(applied.has(a.id)).toBe(true);
  }, 60_000);
