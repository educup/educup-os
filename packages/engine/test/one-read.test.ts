import { afterEach, beforeEach, expect, test } from "bun:test";
import { countQueries } from "@agenteschat/db";
import { workspaceHomeId } from "../src/agents";
import { noInternetWaits } from "../src/agents-reach";
import { onceInRead, oneRead } from "../src/one-read";
import { isEmailVerified, listMembers, myAccount } from "../src/organizations";
import { mySidebarItems, mySidebarOrder, mySidebarToolOrder, mySidebarView } from "../src/sidebar-items";
import { agentBudgetsThisMonth } from "../src/usage";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
beforeEach(async () => {
  f = await setup();
});
afterEach(() => f.close());

test("what several parts of one read ask is read once, and each gets what it would alone", async () => {
  const parts = () =>
    Promise.all([
      listMembers(f.db, f.org.id),
      listMembers(f.db, f.org.id),
      agentBudgetsThisMonth(f.db, f.org.id),
      agentBudgetsThisMonth(f.db, f.org.id),
      mySidebarItems(f.db, f.org.id, f.owner.id),
      mySidebarOrder(f.db, f.org.id, f.owner.id),
      mySidebarToolOrder(f.db, f.org.id, f.owner.id),
      mySidebarView(f.db, f.org.id, f.owner.id),
    ]);
  const alone = await countQueries(parts);
  const shared = await countQueries(() => oneRead(parts));
  expect(shared.result).toEqual(alone.result);
  // One of the members', one of the budgets' with the workspace's default budget, three of the sidebar's row.
  expect(alone.queries - shared.queries).toBe(6);
});

test("nothing outlives its read, nor reaches another one", async () => {
  let loads = 0;
  const load = () => onceInRead(f.db, "k", async () => ++loads);
  expect(await oneRead(() => Promise.all([load(), load()]))).toEqual([1, 1]);
  expect(await oneRead(load)).toBe(2);
  expect([await load(), await load()]).toEqual([3, 4]);
  expect(await Promise.all([oneRead(load), oneRead(load)])).toEqual([5, 6]);
  // Work it left running reads anew once it ended.
  let left: Promise<number> | undefined;
  await oneRead(async () => {
    await load();
    left = Bun.sleep(5).then(load);
  });
  expect(await left).toBe(8);
});

test("a transaction reads on its own", async () => {
  let loads = 0;
  await oneRead(async () => {
    await onceInRead(f.db, "k", async () => ++loads);
    await f.db.transaction((tx) => onceInRead(tx, "k", async () => ++loads));
  });
  expect(loads).toBe(2);
});

test("the person's own row, the workspace's computer and who waits for the internet are asked once by whoever needs them", async () => {
  const parts = () =>
    Promise.all([
      myAccount(f.db, f.owner.id),
      isEmailVerified(f.db, f.owner.id),
      workspaceHomeId(f.db, f.org.id),
      workspaceHomeId(f.db, f.org.id),
      noInternetWaits(f.db, f.org.id),
      noInternetWaits(f.db, f.org.id),
    ]);
  const alone = await countQueries(parts);
  const shared = await countQueries(() => oneRead(parts));
  expect(shared.result).toEqual(alone.result);
  expect(alone.queries - shared.queries).toBe(3);
  expect(shared.result[1]).toBe(false);
});
