import { afterEach, expect, test } from "bun:test";
import { ISSUE_VIEW_NAME_MAX, ISSUES_VIEW_DEFAULT } from "@agenteschat/engine";
import { ISSUE_VIEW_NAME_MAX as APP_NAME_MAX } from "../../../packages/client/src/lib/issue-views";
import { browser, createTestServer, joinByInvitation, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(() => t?.close());

interface View {
  id: string;
  name: string;
  private: boolean;
  open: boolean;
  view: Record<string, unknown>;
  mine: Record<string, unknown>;
}

test("Tasks' named views over HTTP: made, changed for oneself, saved, moved, kept private and deleted", async () => {
  expect(APP_NAME_MAX).toBe(ISSUE_VIEW_NAME_MAX);
  t = await createTestServer();
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const created = (await (await owner("/api/app/organizations", { json: { name: "Acme" } })).json()) as {
    organization: { id: string };
  };
  const orgId = created.organization.id;
  const ana = await joinByInvitation(t, owner, orgId, "ana@example.com");
  const at = `/api/app/organizations/${orgId}/issue-views`;
  const list = async (b: typeof owner) => ((await (await b(at)).json()) as { views: View[] }).views;
  const names = async (b: typeof owner) => (await list(b)).map((v) => v.name);

  expect((await browser(t)(at)).status).toBe(401);
  expect(await list(owner)).toEqual([]);

  const view = { ...ISSUES_VIEW_DEFAULT, layout: "list" };
  const made = await owner(at, { json: { name: "Sprint", view } });
  expect(made.status).toBe(201);
  const sprint = (await made.json()) as View;
  expect(sprint).toMatchObject({ name: "Sprint", projectId: null, private: false, open: false, view, mine: view });
  await owner(at, { json: { name: "Mine", private: true, view } });
  await owner(at, { json: { name: "Triage", view } });
  expect(await names(owner)).toEqual(["Sprint", "Mine", "Triage"]);
  expect(await names(ana)).toEqual(["Sprint", "Triage"]);

  // The configuration is checked by the view's own schema, and a name by its length.
  expect((await owner(at, { json: { name: "Bad", view: { ...view, layout: "map" } } })).status).toBe(400);
  expect((await owner(at, { json: { name: " ", view } })).status).toBe(400);
  expect((await owner(at, { json: { name: "x".repeat(61), view } })).status).toBe(400);

  // Ana's change is Ana's until saved.
  const kept = await ana(`${at}/${sprint.id}/mine`, { method: "PUT", json: { view: { ...view, done: "hidden" } } });
  expect(await kept.json()).toMatchObject({ view: { done: "all" }, mine: { done: "hidden" } });
  expect((await list(owner))[0]?.mine.done).toBe("all");
  await ana(`${at}/${sprint.id}`, { method: "PATCH", json: { view: { ...view, done: "hidden" } } });
  expect((await list(owner))[0]?.view.done).toBe("hidden");

  expect((await ana(`${at}/open`, { method: "PUT", json: { projectId: null, viewId: sprint.id } })).status).toBe(204);
  expect((await list(ana)).map((v) => v.open)).toEqual([true, false]);
  expect((await list(owner)).some((v) => v.open)).toBe(false);

  // Someone else's private view is not there, by its id either.
  const mine = (await list(owner)).find((v) => v.private) as View;
  expect((await ana(`${at}/${mine.id}`, { method: "PATCH", json: { name: "X" } })).status).toBe(404);
  expect((await ana(`${at}/${mine.id}`, { method: "DELETE" })).status).toBe(404);

  await ana(`${at}/${sprint.id}`, { method: "PATCH", json: { name: "Now", move: "right" } });
  expect(await names(ana)).toEqual(["Triage", "Now"]);
  expect((await ana(`${at}/${sprint.id}`, { method: "DELETE" })).status).toBe(204);
  expect(await names(owner)).toEqual(["Mine", "Triage"]);

  // "My view", by its own id: named, changed, saved and moved, never deleted.
  type Own = View & { index: number };
  const own = async (b: typeof owner) => ((await (await b(at)).json()) as { own: Own }).own;
  expect(await own(ana)).toMatchObject({ id: "mine", name: "", private: true, index: 0, mine: ISSUES_VIEW_DEFAULT });
  const put = await ana(`${at}/mine/mine`, { method: "PUT", json: { view } });
  expect(await put.json()).toMatchObject({ id: "mine", view: { layout: "board" }, mine: { layout: "list" } });
  const older = `/api/app/organizations/${orgId}/me/issues-view`;
  expect(await (await ana(older)).json()).toEqual({ view });
  await ana(`${at}/mine`, { method: "PATCH", json: { name: "My day", view, move: "right" } });
  expect(await own(ana)).toMatchObject({ name: "My day", view: { layout: "list" }, index: 1 });
  expect(await own(owner)).toMatchObject({ name: "", view: { layout: "board" }, index: 0 });
  expect((await ana(`${at}/mine`, { method: "DELETE" })).status).toBe(400);
  expect((await ana(`${at}/other`, { method: "PATCH", json: { name: "X" } })).status).toBe(400);

  // The project and the GitHub filter are checked too, and an app that sends neither changes neither.
  const all = (await list(ana))[0] as View;
  for (const bad of [{ project: "x" }, { github: "drop table" }])
    expect((await ana(`${at}/${all.id}/mine`, { method: "PUT", json: { view: { ...view, ...bad } } })).status).toBe(
      400,
    );
  const chosen = { ...view, project: "none", github: "repo:example/one" };
  await ana(`${at}/${all.id}/mine`, { method: "PUT", json: { view: chosen } });
  const { project: _p, github: _g, ...before } = { ...view, done: "hidden" };
  const kept2 = await ana(`${at}/${all.id}/mine`, { method: "PUT", json: { view: before } });
  expect(await kept2.json()).toMatchObject({ mine: { ...chosen, done: "hidden" }, view: { project: "" } });
});
