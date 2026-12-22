import { afterEach, expect, test } from "bun:test";
import { schema } from "@agenteschat/db";
import { listIssueSprints, saveIssueSprints, sprintByName, sprintsAround } from "../src/issue-sprints";
import { createIssue, getIssue, listIssues, updateIssue } from "../src/issues";
import { addUser, setup } from "./fixtures";

let f: Awaited<ReturnType<typeof setup>>;
afterEach(() => f?.close());

const week = (name: string, startDate: string, days = 7) => ({ name, startDate, days });

test("the sprint of a day, and the ones around it across a break", () => {
  const list = [week("C", "2026-01-26"), week("A", "2026-01-05"), week("B", "2026-01-12")];
  const names = (day: string) => {
    const { previous, current, next } = sprintsAround(list, day);
    return [previous?.name, current?.name, next?.name];
  };
  expect(names("2026-01-05")).toEqual([undefined, "A", "B"]);
  expect(names("2026-01-11")).toEqual([undefined, "A", "B"]);
  expect(names("2026-01-12")).toEqual(["A", "B", "C"]);
  // A break: no sprint is going on.
  expect(names("2026-01-20")).toEqual(["B", undefined, "C"]);
  expect(names("2026-03-01")).toEqual(["C", undefined, undefined]);
});

async function workspace() {
  f = await setup();
  const { db, pubsub } = f;
  const orgId = f.org.id;
  const [shop, site] = await db
    .insert(schema.issueProjects)
    .values([
      { orgId, name: "Shop" },
      { orgId, name: "Site" },
    ])
    .returning();
  const deps = { db, pubsub };
  const me = { type: "person" as const, userId: f.owner.id };
  const save = (list: Parameters<typeof saveIssueSprints>[4], projectId = shop?.id as string) =>
    saveIssueSprints(deps, f.owner.id, orgId, projectId, list);
  return { db, orgId, deps, me, save, shop: shop?.id as string, site: site?.id as string };
}

test("a project's own sprints are saved whole: kept by id, never overlapping, one taken out frees its tasks", async () => {
  const w = await workspace();
  const [one, two] = await w.save([week("Two", "2026-01-12"), week(" One ", "2026-01-05")]);
  expect([one?.name, two?.name]).toEqual(["One", "Two"]);
  const task = await createIssue(w.deps, w.me, w.orgId, { title: "A", projectId: w.shop, sprintId: one?.id });
  expect(task.sprint).toEqual({ id: one?.id as string, name: "One", startDate: "2026-01-05", days: 7 });
  await w.save([{ ...one!, name: "First", days: 5 }]);
  const now = () => getIssue(w.db, w.me, w.orgId, { id: task.id });
  expect((await now()).sprint).toMatchObject({ id: one?.id, name: "First", days: 5 });
  await expect(w.save([week("A", "2026-01-05", 8), week("B", "2026-01-12")])).rejects.toMatchObject({
    code: "issue_sprint.overlap",
  });
  for (const bad of [week("A", "2026-13-05"), week("A", "2026-01-05", 0), week("  ", "2026-01-05")])
    await expect(w.save([bad])).rejects.toThrow();
  expect((await listIssueSprints(w.db, f.owner.id, w.orgId)).map((p) => [p.projectId, p.github])).toEqual([
    [w.shop, null],
  ]);
  await w.save([]);
  expect((await now()).sprint).toBeNull();
  const { id: outsider } = await addUser(w.db, "vic");
  await expect(saveIssueSprints(w.deps, outsider, w.orgId, w.shop, [])).rejects.toThrow();
});

test("a task is only in a sprint of its project, and leaves it with the project", async () => {
  const w = await workspace();
  const [one] = await w.save([week("One", "2026-01-05")]);
  const [other] = await w.save([week("Other", "2026-01-05")], w.site);
  const wrong = { code: "issue_sprint.not_found" };
  const make = (over: object) => createIssue(w.deps, w.me, w.orgId, { title: "A", ...over });
  await expect(make({ projectId: w.shop, sprintId: other?.id })).rejects.toMatchObject(wrong);
  await expect(make({ sprintId: one?.id })).rejects.toMatchObject(wrong);
  const task = await make({ projectId: w.shop, sprintId: one?.id });
  await make({ projectId: w.shop });
  const edit = (patch: object) => updateIssue(w.deps, w.me, w.orgId, task.id, patch);
  await expect(edit({ sprintId: other?.id })).rejects.toMatchObject(wrong);
  expect((await listIssues(w.db, w.me, w.orgId, { sprintId: one?.id })).map((i) => i.id)).toEqual([task.id]);
  expect((await edit({ projectId: w.site, sprintId: other?.id })).sprint?.name).toBe("Other");
  expect((await edit({ projectId: w.shop })).sprint).toBeNull();
});

test("an agent names a sprint by where it is from today or by its name", async () => {
  const w = await workspace();
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  await w.save([week("Alpha", day(-3)), week("Beta", day(4))]);
  const named = async (name: string) => (await sprintByName(w.db, w.orgId, w.shop, name)).name;
  expect([await named("current"), await named("Next"), await named("beta")]).toEqual(["Alpha", "Beta", "Beta"]);
  await expect(named("previous")).rejects.toThrow('Around today: "Alpha", "Beta".');
  await expect(sprintByName(w.db, w.orgId, null, "current")).rejects.toThrow("needs a project");
});
