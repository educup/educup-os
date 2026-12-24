import { afterEach, expect, test } from "bun:test";
import { orgTopic, userTopic } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import { deleteIssueProject } from "../src/issue-projects";
import {
  createNamedIssuesView,
  deleteNamedIssuesView,
  ISSUE_VIEWS_MAX,
  keepNamedIssuesView,
  listNamedIssuesViews,
  myIssuesView,
  openNamedIssuesView,
  setMyIssuesView,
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
  const list = (by: string) => listNamedIssuesViews(db, by, orgId).then((l) => l.views);
  const names = async (by: string) => (await list(by)).map((v) => v.name);
  const own = async (by: string) => (await listNamedIssuesViews(db, by, orgId)).own;
  const keep = (by: string, id: string, view: unknown) => keepNamedIssuesView(db, by, orgId, id, view);
  return { db, orgId, deps, owner, ana, vic, shop: shop?.id as string, make, patch, list, names, own, keep };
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

test("one list whatever the project: the last one opened of all, and for a link or an older app of each project", async () => {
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
  const last = async () => (await listNamedIssuesViews(w.db, w.owner, w.orgId)).opened;
  expect(await last()).toBe(other.id);
  await open(w.shop, shop.id);
  expect(await last()).toBe(shop.id);
  await open(null, null);
  expect(await opened()).toEqual(["Shop"]);
  expect(await last()).toBe("mine");
  // One moved to another project since: it opens where it is now.
  await open(null, shop.id);
  expect(await last()).toBe(shop.id);
  await expect(w.make(w.ana, "X", { projectId: crypto.randomUUID() })).rejects.toMatchObject({ name: "NotFoundError" });
});

test("the day it came, what opened over every task still opens", async () => {
  const w = await workspace();
  const all = await w.make(w.ana, "All");
  const shop = await w.make(w.ana, "Shop", { projectId: w.shop });
  // As the rows were left by a server that kept one for each place, and nothing of the last of all.
  await w.db
    .insert(schema.issueViewStates)
    .values([shop.id, all.id].map((viewId) => ({ orgId: w.orgId, userId: w.vic, viewId, open: true })));
  expect((await listNamedIssuesViews(w.db, w.vic, w.orgId)).opened).toBe(all.id);
  expect((await listNamedIssuesViews(w.db, w.owner, w.orgId)).opened).toBe("mine");
});

const share = (w: Awaited<ReturnType<typeof workspace>>, userIds: string[]) =>
  w.db.insert(schema.projectIntegrations).values({
    orgId: w.orgId,
    projectId: w.shop,
    provider: "github-team",
    connectionId: "1",
    remoteProject: "PVT_1",
    mode: "two-way",
    settings: { audience: { roleIds: [], userIds } },
  });

test("the project is a part of the view: a view of before says it by its column, and a change to it is saved whole", async () => {
  const w = await workspace();
  // As an older server left it: the project in the column alone.
  const { project: _p, github: _g, ...before } = look({ layout: "list" });
  const [row] = await w.db
    .insert(schema.issueViews)
    .values({ orgId: w.orgId, projectId: w.shop, name: "Old", view: before, position: 1 })
    .returning();
  const id = row?.id as string;
  const of = async (by: string) => (await w.list(by)).find((v) => v.id === id);
  expect(await of(w.vic)).toMatchObject({ projectId: w.shop, view: { project: w.shop }, mine: { project: w.shop } });
  await w.keep(w.vic, id, look({ layout: "list", project: "none", github: "has:pr" }));
  expect(await of(w.vic)).toMatchObject({ view: { project: w.shop }, mine: { project: "none", github: "has:pr" } });
  // A colleague saves another part and another project: only the part Vic changed stays Vic's.
  await w.patch(w.ana, id, { view: look({ layout: "board", project: "" }) });
  expect(await of(w.vic)).toMatchObject({
    projectId: null,
    view: { project: "", layout: "board" },
    mine: { project: "none", github: "has:pr", layout: "board" },
  });
  await w.patch(w.ana, id, { view: look({ project: "none" }) });
  expect((await of(w.owner))?.view.project).toBe("none");
  // Discarded: sent as saved.
  await w.keep(w.vic, id, look({ project: "none" }));
  expect((await of(w.vic))?.mine).toEqual((await of(w.vic))?.view as IssuesView);
});

test("an older app says nothing of the project: it stays, and a view it makes is over the one on its screen", async () => {
  const w = await workspace();
  const { project: _p, github: _g, ...older } = look({ layout: "list" });
  const made = await createNamedIssuesView(w.deps, w.ana, w.orgId, {
    name: "From the phone",
    projectId: w.shop,
    private: false,
    view: older,
  });
  expect(made).toMatchObject({ projectId: w.shop, view: { project: w.shop } });
  await w.keep(w.ana, made.id, { ...older, layout: "board" });
  const saved = await w.patch(w.ana, made.id, { view: { ...older, layout: "board" } });
  expect(saved).toMatchObject({ projectId: w.shop, view: { project: w.shop, layout: "board" } });
  // Every task on its screen, whatever the view it copies had chosen.
  const copy = await w.make(w.ana, "Copy", { projectId: null, view: look({ project: w.shop }) });
  expect(copy).toMatchObject({ projectId: null, view: { project: "" } });
  const { id } = await createNamedIssuesView(w.deps, w.ana, w.orgId, {
    name: "New app",
    private: false,
    view: look({ project: w.shop }),
  });
  expect((await w.list(w.ana)).find((v) => v.id === id)?.projectId).toBe(w.shop);
});

test("assigned to me is kept as such, for whoever reads the view, and an older app leaves it as it is", async () => {
  const w = await workspace();
  const { id } = await w.make(w.ana, "Mine", { view: look({ assignedToMe: true }) });
  for (const who of [w.ana, w.vic])
    expect((await w.list(who)).find((v) => v.id === id)?.mine).toMatchObject({ assignedToMe: true, assignees: [] });
  const { assignedToMe: _a, ...older } = look({ layout: "list" });
  expect(await w.patch(w.ana, id, { view: older })).toMatchObject({ view: { assignedToMe: true, layout: "list" } });
});

test("nobody saves a view over a project they don't see, and one saved over it leaves who doesn't", async () => {
  const w = await workspace();
  await share(w, [w.vic]);
  const view = await w.make(w.ana, "Triage");
  const gone = { name: "NotFoundError" };
  await expect(w.patch(w.ana, view.id, { view: look({ project: w.shop }) })).rejects.toMatchObject(gone);
  await expect(w.patch(w.ana, view.id, { view: look({ project: crypto.randomUUID() }) })).rejects.toMatchObject(gone);
  await w.patch(w.owner, view.id, { view: look({ project: w.shop }) });
  expect(await w.names(w.vic)).toEqual(["Triage"]);
  expect(await w.names(w.ana)).toEqual([]);
  // Nor does its place in the order tell of it: Ana's two are side by side.
  await w.make(w.ana, "A");
  const b = await w.make(w.ana, "B");
  await w.patch(w.ana, b.id, { move: "left" });
  expect(await w.names(w.ana)).toEqual(["B", "A"]);
});

test("a project deleted: its views stay over every task, and so does what someone had chosen", async () => {
  const w = await workspace();
  const heard: unknown[] = [];
  const view = await w.make(w.ana, "Shop", { projectId: w.shop, view: look({ priorities: ["high"] }) });
  const other = await w.make(w.ana, "Other", { view: look({ project: "none" }) });
  await w.keep(w.vic, other.id, look({ project: w.shop }));
  await w.keep(w.vic, "mine", look({ project: w.shop, layout: "list" }));
  await w.deps.pubsub.subscribe(orgTopic(w.orgId), (e) => void heard.push(e));
  await deleteIssueProject(w.deps, w.ana, w.orgId, w.shop);
  const now = await w.list(w.vic);
  expect(now.find((v) => v.id === view.id)).toMatchObject({
    projectId: null,
    view: { project: "", priorities: ["high"] },
    mine: { project: "", priorities: ["high"] },
  });
  expect(now.find((v) => v.id === other.id)?.mine.project).toBe("none");
  expect((await w.own(w.vic)).mine).toMatchObject({ project: "", layout: "list" });
  expect(JSON.stringify(heard)).toContain("issue.views");
});

test("a project only some see, deleted: its shared views go with it, so nobody else reads their names", async () => {
  const w = await workspace();
  await w.make(w.owner, "Secret board", { projectId: w.shop });
  await share(w, [w.vic]);
  await w.make(w.vic, "Mine there", { projectId: w.shop, private: true });
  await deleteIssueProject(w.deps, w.owner, w.orgId, w.shop);
  expect(await w.names(w.ana)).toEqual([]);
  expect(await w.names(w.owner)).toEqual([]);
  expect(await w.names(w.vic)).toEqual(["Mine there"]);
});

test("my own view: as it was, then named, changed, discarded and saved, and nobody else hears of it", async () => {
  const w = await workspace();
  const heard: string[] = [];
  await w.deps.pubsub.subscribe(orgTopic(w.orgId), () => void heard.push("everyone"));
  await w.deps.pubsub.subscribe(userTopic(w.orgId, w.vic), () => void heard.push("vic"));
  // As the row was before any of this.
  const { project: _p, github: _g, ...before } = look({ layout: "list", collapsed: ["high"] });
  await w.db
    .update(schema.organizationMembers)
    .set({ issuesView: before })
    .where(and(eq(schema.organizationMembers.orgId, w.orgId), eq(schema.organizationMembers.userId, w.vic)));
  const was = look({ layout: "list" });
  expect(await w.own(w.vic)).toMatchObject({
    id: "mine",
    name: "",
    private: true,
    index: 0,
    view: was,
    mine: { ...was, collapsed: ["high"] },
  });
  // Who only reads the tasks has theirs too.
  await w.patch(w.vic, "mine", { name: "  My   day " });
  expect((await w.own(w.vic)).name).toBe("My day");
  expect((await w.own(w.ana)).name).toBe("");
  await w.keep(w.vic, "mine", look({ layout: "board", project: w.shop }));
  await w.keep(w.vic, "mine", look({ layout: "board", project: w.shop, done: "hidden" }));
  expect(await w.own(w.vic)).toMatchObject({ view: was, mine: { layout: "board", project: w.shop, done: "hidden" } });
  await w.keep(w.vic, "mine", was);
  expect(await w.own(w.vic)).toMatchObject({ view: was, mine: was, name: "My day" });
  const saved = await w.patch(w.vic, "mine", { view: look({ project: w.shop, widths: { title: 400 } }) });
  expect(saved.view).toEqual(look({ project: w.shop }));
  expect(saved.mine).toEqual(look({ project: w.shop, widths: { title: 400 } }));
  expect((await w.own(w.ana)).mine).toEqual(look());
  await expect(w.patch(w.vic, "mine", { private: false })).rejects.toMatchObject({ name: "ValidationError" });
  await expect(w.patch(w.vic, "mine", { name: " " })).rejects.toMatchObject({ name: "ValidationError" });
  expect(new Set(heard)).toEqual(new Set(["vic"]));
});

test("an older app writes my own view with no idea of saving: that is saved, and what waited still waits", async () => {
  const w = await workspace();
  const due = { by: "due" as const, desc: false };
  await w.patch(w.vic, "mine", { name: "My day" });
  await w.keep(w.vic, "mine", look({ labels: ["bug"], project: w.shop }));
  // It reads it as it is on screen, and sends back every part it was given but the ones it doesn't know.
  const { project: _p, github: _g, ...read } = await myIssuesView(w.db, w.orgId, w.vic);
  expect(read.labels).toEqual(["bug"]);
  const wrote = await setMyIssuesView(w.db, w.orgId, w.vic, { ...read, sort: "due", sorts: [due] });
  expect(wrote).toEqual(look({ labels: ["bug"], project: w.shop, sort: "due", sorts: [due] }));
  expect(await w.own(w.vic)).toMatchObject({
    name: "My day",
    view: look({ sort: "due", sorts: [due] }),
    mine: look({ labels: ["bug"], project: w.shop, sort: "due", sorts: [due] }),
  });
  // Someone who only ever used such an app has nothing left to save.
  await setMyIssuesView(w.db, w.orgId, w.ana, look({ layout: "list" }));
  const { view, mine } = await w.own(w.ana);
  expect(view).toEqual(mine);
});

test("my own view moves among the tabs for me alone, past the others and they past it, however often", async () => {
  const w = await workspace();
  // Of before the one list: each place counted its own from one.
  await w.db.insert(schema.issueViews).values(
    [
      { name: "A", position: 1, projectId: null },
      { name: "B", position: 1, projectId: w.shop },
      { name: "C", position: 2, projectId: null },
    ].map((v) => ({ ...v, orgId: w.orgId, view: {} })),
  );
  const strip = async (by: string) => {
    const { views, own } = await listNamedIssuesViews(w.db, by, w.orgId);
    const tabs = views.map((v) => v.name);
    tabs.splice(own.index, 0, "Mine");
    return tabs;
  };
  const idOf = async (name: string) => (await w.list(w.ana)).find((v) => v.name === name)?.id as string;
  const order = (await strip(w.ana)).slice(1);
  const [first = "", second = "", third = ""] = order;
  expect(third).toBe("C");
  await w.patch(w.ana, "mine", { move: "left" });
  expect(await strip(w.ana)).toEqual(["Mine", ...order]);
  await w.patch(w.ana, "mine", { move: "right" });
  await w.patch(w.vic, "mine", { move: "right" });
  await w.patch(w.vic, "mine", { move: "right" });
  expect(await strip(w.ana)).toEqual([first, "Mine", second, third]);
  expect(await strip(w.vic)).toEqual([first, second, "Mine", third]);
  // A shared one that passes Ana's own moves only Ana's: the others' order is as it was.
  await w.patch(w.ana, await idOf(second), { move: "left" });
  expect(await strip(w.ana)).toEqual([first, second, "Mine", third]);
  expect(await strip(w.owner)).toEqual(["Mine", ...order]);
  for (let i = 0; i < 60; i++) await w.patch(w.ana, "mine", { move: i % 2 ? "right" : "left" });
  // Until no number is left there: everyone's own stays between the same two.
  for (let i = 0; i < 60; i++) await w.patch(w.ana, await idOf(third), { move: i % 2 ? "right" : "left" });
  expect(await strip(w.ana)).toEqual([first, second, "Mine", third]);
  expect(await strip(w.vic)).toEqual([first, second, "Mine", third]);
  await w.patch(w.ana, "mine", { move: "right" });
  await w.patch(w.ana, "mine", { move: "right" });
  expect((await strip(w.ana)).at(-1)).toBe("Mine");
  // A new one goes last, after it.
  await w.make(w.ana, "D");
  expect((await strip(w.ana)).slice(-2)).toEqual(["Mine", "D"]);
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

test("so many shared views fit, and as many of each person's own", async () => {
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
  // Another project is no other place.
  await expect(w.make(w.ana, "Elsewhere", { projectId: w.shop })).rejects.toMatchObject(full);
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
