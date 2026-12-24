import { afterEach, expect, test } from "bun:test";
import { orgTopic, userTopic } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import {
  createNamedIssuesView,
  deleteNamedIssuesView,
  ISSUE_VIEWS_MAX,
  keepNamedIssuesView,
  listNamedIssuesViews,
  openNamedIssuesView,
  updateNamedIssuesView,
} from "../src/issue-views";
import { ISSUES_VIEW_DEFAULT, type IssuesView } from "../src/issues-view";
import { addMember, everyoneWithout, setup } from "./fixtures";

let f: Awaited<ReturnType<typeof setup>>;
afterEach(() => f?.close());

const look = (over: Partial<IssuesView> = {}): IssuesView => ({ ...ISSUES_VIEW_DEFAULT, ...over });

async function workspace() {
  f = await setup();
  const { db, pubsub } = f;
  const orgId = f.org.id;
  const deps = { db, pubsub };
  const owner = f.owner.id;
  // Ana may write tasks, by a role of theirs. Vic only reads them.
  const ana = (await addMember(db, orgId, "member", "ana")).id;
  const vic = (await addMember(db, orgId, "member", "vic")).id;
  await everyoneWithout(db, orgId, "post");
  const [writer] = await db
    .insert(schema.orgRoles)
    .values({ orgId, name: "Writer", kind: "custom", position: 1, permissions: ["post"] })
    .returning();
  await db.insert(schema.organizationMemberRoles).values({ orgId, userId: ana, roleId: writer?.id as string });
  const [shop] = await db.insert(schema.issueProjects).values({ orgId, name: "Shop" }).returning();
  const make = (
    by: string,
    name: string,
    over: { projectId?: string | null; private?: boolean; view?: IssuesView } = {},
  ) => createNamedIssuesView(deps, by, orgId, { projectId: null, private: false, view: look(), ...over, name });
  const patch = (by: string, id: string, change: Parameters<typeof updateNamedIssuesView>[4]) =>
    updateNamedIssuesView(deps, by, orgId, id, change);
  const list = (by: string) => listNamedIssuesViews(db, by, orgId);
  const names = async (by: string) => (await list(by)).map((v) => v.name);
  return { db, orgId, deps, owner, ana, vic, shop: shop?.id as string, make, patch, list, names };
}

test("a shared view is everyone's, and only who may write tasks makes or changes one", async () => {
  const w = await workspace();
  const view = await w.make(w.ana, "  By   sprint ", { view: look({ layout: "list", group: "sprint" }) });
  expect(view).toMatchObject({ name: "By sprint", private: false, projectId: null, open: false });
  expect(view.mine).toEqual(look({ layout: "list", group: "sprint" }));
  expect(await w.names(w.vic)).toEqual(["By sprint"]);
  const forbidden = { name: "ForbiddenError" };
  await expect(w.make(w.vic, "Mine")).rejects.toMatchObject(forbidden);
  await expect(w.patch(w.vic, view.id, { name: "X" })).rejects.toMatchObject(forbidden);
  await expect(w.patch(w.vic, view.id, { move: "left" })).rejects.toMatchObject(forbidden);
  await expect(w.patch(w.vic, view.id, { private: true })).rejects.toMatchObject(forbidden);
  await expect(deleteNamedIssuesView(w.deps, w.vic, w.orgId, view.id)).rejects.toMatchObject(forbidden);
  await expect(w.make(w.ana, "   ")).rejects.toMatchObject({ name: "ValidationError" });
  expect((await w.make(w.ana, "x".repeat(80))).name).toHaveLength(60);
  await deleteNamedIssuesView(w.deps, w.owner, w.orgId, view.id);
  expect(await w.names(w.ana)).not.toContain("By sprint");
});

test("a private view is its owner's alone: nobody else reads, changes or hears of it, administrators included", async () => {
  const w = await workspace();
  const heard: string[] = [];
  await w.deps.pubsub.subscribe(orgTopic(w.orgId), () => void heard.push("everyone"));
  await w.deps.pubsub.subscribe(userTopic(w.orgId, w.vic), () => void heard.push("vic"));
  // Even who may only read the tasks keeps views of their own.
  const mine = await w.make(w.vic, "Mine", { private: true });
  await w.patch(w.vic, mine.id, { name: "Still mine" });
  expect(await w.names(w.vic)).toEqual(["Still mine"]);
  expect(await w.names(w.owner)).toEqual([]);
  const gone = { name: "NotFoundError" };
  await expect(w.patch(w.owner, mine.id, { name: "X" })).rejects.toMatchObject(gone);
  await expect(keepNamedIssuesView(w.db, w.owner, w.orgId, mine.id, look())).rejects.toMatchObject(gone);
  await expect(deleteNamedIssuesView(w.deps, w.owner, w.orgId, mine.id)).rejects.toMatchObject(gone);
  await expect(openNamedIssuesView(w.db, w.owner, w.orgId, { projectId: null, viewId: mine.id })).rejects.toMatchObject(
    gone,
  );
  // Sharing it takes the right to write tasks.
  await expect(w.patch(w.vic, mine.id, { private: false })).rejects.toMatchObject({ name: "ForbiddenError" });
  expect(heard).toEqual(["vic", "vic"]);
});

test("a view made private leaves the others' tabs with what they had changed, and comes back clean", async () => {
  const w = await workspace();
  const view = await w.make(w.ana, "Triage");
  await keepNamedIssuesView(w.db, w.owner, w.orgId, view.id, look({ layout: "list" }));
  expect((await w.patch(w.ana, view.id, { private: true })).private).toBe(true);
  expect(await w.names(w.owner)).toEqual([]);
  await w.patch(w.ana, view.id, { private: false });
  expect((await w.list(w.owner))[0]?.mine.layout).toBe("board");
});

test("what someone changes is theirs until they save it, and the rest of the view still follows the others", async () => {
  const w = await workspace();
  const view = await w.make(w.ana, "Triage");
  const of = async (by: string) => (await w.list(by)).find((v) => v.id === view.id);
  const kept = await keepNamedIssuesView(
    w.db,
    w.owner,
    w.orgId,
    view.id,
    look({ layout: "list", widths: { title: 400 } }),
  );
  expect(kept.view.layout).toBe("board");
  expect(kept.mine).toEqual(look({ layout: "list", widths: { title: 400 } }));
  expect((await of(w.ana))?.mine).toEqual(look());
  // Ana saves another part: it reaches the owner under their own change.
  await w.patch(w.ana, view.id, { view: look({ priorities: ["high"], collapsed: ["low"] }) });
  expect((await of(w.owner))?.view).toEqual(look({ priorities: ["high"] }));
  expect((await of(w.owner))?.mine).toEqual(look({ priorities: ["high"], layout: "list", widths: { title: 400 } }));
  // Saving: everyone's now, with no change of theirs left; widths and folds stay each person's.
  const mine = (await of(w.owner))?.mine;
  const saved = await w.patch(w.owner, view.id, { view: mine });
  expect(saved.view).toEqual(look({ priorities: ["high"], layout: "list" }));
  expect(saved.mine.widths).toEqual({ title: 400 });
  expect((await of(w.ana))?.mine).toEqual(look({ priorities: ["high"], layout: "list", collapsed: ["low"] }));
  // Back at what is saved: nothing of the change is kept, so a later save by someone else shows whole.
  await keepNamedIssuesView(w.db, w.owner, w.orgId, view.id, look({ layout: "board" }));
  await keepNamedIssuesView(w.db, w.owner, w.orgId, view.id, saved.mine);
  const [state] = await w.db
    .select()
    .from(schema.issueViewStates)
    .where(and(eq(schema.issueViewStates.viewId, view.id), eq(schema.issueViewStates.userId, w.owner)));
  expect(state).toMatchObject({ draft: {}, personal: { collapsed: [], widths: { title: 400 } } });
});

test("an order of several fields is one change: a rule more is kept whole, whatever order someone else saves", async () => {
  const w = await workspace();
  const due = { by: "due" as const, desc: false };
  const urgent = { by: "priority" as const, desc: true };
  const byTitle = { by: "title" as const, desc: false };
  const view = await w.make(w.ana, "Triage", { view: look({ sort: "priority", sorts: [urgent] }) });
  const mine = async () => (await w.list(w.owner)).find((v) => v.id === view.id)?.mine;
  // The first rule stays, so its word does too: only the list of them differs.
  await keepNamedIssuesView(w.db, w.owner, w.orgId, view.id, look({ sort: "priority", sorts: [urgent, due] }));
  await w.patch(w.ana, view.id, { view: look({ sort: "due", sorts: [due] }) });
  expect(await mine()).toMatchObject({ sort: "priority", sorts: [urgent, due] });
  // A field the old word has no name for.
  await keepNamedIssuesView(w.db, w.owner, w.orgId, view.id, look({ sorts: [byTitle] }));
  await w.patch(w.ana, view.id, { view: look({ sort: "priority", sorts: [urgent] }) });
  expect(await mine()).toMatchObject({ sort: "manual", sorts: [byTitle] });
  // Saved by an app from before the rules, which sends the word alone: the whole order is that word's.
  const { sorts: _sorts, ...older } = look({ sort: "due" });
  const saved = await w.patch(w.owner, view.id, { view: older });
  expect(saved.view).toMatchObject({ sort: "due", sorts: [due] });
  expect(saved.mine).toEqual(saved.view);
});

test("each place has its own views and its own last one opened", async () => {
  const w = await workspace();
  const all = await w.make(w.ana, "All");
  const other = await w.make(w.ana, "Other");
  const shop = await w.make(w.ana, "Shop", { projectId: w.shop });
  const open = (projectId: string | null, viewId: string | null) =>
    openNamedIssuesView(w.db, w.owner, w.orgId, { projectId, viewId });
  const opened = async (by = w.owner) => (await w.list(by)).filter((v) => v.open).map((v) => v.name);
  await open(null, all.id);
  await open(w.shop, shop.id);
  expect(await opened()).toEqual(["All", "Shop"]);
  expect(await opened(w.ana)).toEqual([]);
  await open(null, other.id);
  expect((await opened()).sort()).toEqual(["Other", "Shop"]);
  await open(null, null);
  expect(await opened()).toEqual(["Shop"]);
  // A view opens only where it belongs.
  await expect(open(null, shop.id)).rejects.toMatchObject({ name: "NotFoundError" });
  await expect(w.make(w.ana, "X", { projectId: crypto.randomUUID() })).rejects.toMatchObject({ name: "NotFoundError" });
  // The project's go with it.
  await w.db.delete(schema.issueProjects).where(eq(schema.issueProjects.id, w.shop));
  expect(await w.names(w.owner)).toEqual(["All", "Other"]);
});

test("a view of a project shared from GitHub is seen by who sees that project", async () => {
  const w = await workspace();
  const view = await w.make(w.owner, "Board", { projectId: w.shop });
  await w.db.insert(schema.projectIntegrations).values({
    orgId: w.orgId,
    projectId: w.shop,
    provider: "github-team",
    connectionId: "1",
    remoteProject: "PVT_1",
    mode: "two-way",
    settings: { audience: { roleIds: [], userIds: [w.vic] } },
  });
  expect(await w.names(w.owner)).toEqual(["Board"]);
  expect(await w.names(w.vic)).toEqual(["Board"]);
  expect(await w.names(w.ana)).toEqual([]);
  await expect(w.patch(w.ana, view.id, { name: "X" })).rejects.toMatchObject({ name: "NotFoundError" });
  await expect(w.make(w.ana, "X", { projectId: w.shop })).rejects.toMatchObject({ name: "NotFoundError" });
});

test("tabs move one place at a time among the ones the person sees, however often", async () => {
  const w = await workspace();
  await w.make(w.ana, "A");
  await w.make(w.owner, "Hidden", { private: true });
  const b = await w.make(w.ana, "B");
  const c = await w.make(w.ana, "C");
  await w.patch(w.ana, b.id, { move: "left" });
  expect(await w.names(w.ana)).toEqual(["B", "A", "C"]);
  expect(await w.names(w.owner)).toEqual(["B", "A", "Hidden", "C"]);
  // At the end already: it stays.
  await w.patch(w.ana, c.id, { move: "right" });
  expect(await w.names(w.ana)).toEqual(["B", "A", "C"]);
  // Two tabs swapped between the same neighbours until no number is left between them.
  await w.make(w.ana, "D");
  for (let i = 0; i < 30; i++) {
    await w.patch(w.ana, c.id, { move: "left" });
    expect(await w.names(w.ana)).toEqual(["B", "C", "A", "D"]);
    await w.patch(w.ana, c.id, { move: "right" });
    expect(await w.names(w.ana)).toEqual(["B", "A", "C", "D"]);
  }
});

test("a place holds so many shared views, and as many of each person's own", async () => {
  const w = await workspace();
  await w.db
    .insert(schema.issueViews)
    .values(
      Array.from({ length: ISSUE_VIEWS_MAX }, (_, i) => ({ orgId: w.orgId, name: `V${i}`, view: {}, position: i })),
    );
  const full = { code: "issue_view.too_many" };
  await expect(w.make(w.ana, "One more")).rejects.toMatchObject(full);
  const mine = await w.make(w.ana, "Mine", { private: true });
  await expect(w.patch(w.ana, mine.id, { private: false })).rejects.toMatchObject(full);
  await w.make(w.ana, "Elsewhere", { projectId: w.shop });
});

test("someone's own views and changes leave the workspace with them, the shared ones they made stay", async () => {
  const w = await workspace();
  const shared = await w.make(w.ana, "Shared");
  await w.make(w.ana, "Mine", { private: true });
  await keepNamedIssuesView(w.db, w.ana, w.orgId, shared.id, look({ layout: "list" }));
  await w.db
    .delete(schema.organizationMembers)
    .where(and(eq(schema.organizationMembers.orgId, w.orgId), eq(schema.organizationMembers.userId, w.ana)));
  expect((await w.db.select().from(schema.issueViews)).map((v) => v.name)).toEqual(["Shared"]);
  expect(await w.db.select().from(schema.issueViewStates)).toEqual([]);
});
