import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { pickSnapshotQueries } from "../src/api/snapshot";
import { accessKey, deskKeys, reconcileViews, reflectRead, trimViews } from "../src/lib/support-cache";
import type { Account } from "../src/lib/support-types";

const account: Account = {
  connectionId: "front",
  appId: "sample",
  label: "Sample",
  region: "us",
  enabled: true,
  complete: true,
  revision: 7,
  lastSuccess: null,
  nextAttempt: null,
  errorCode: null,
  personal: true,
  canWrite: true,
  sender: null,
  shared: false,
  assistant: false,
  panels: [],
  teams: [],
  admins: [],
  policy: {
    userId: "me",
    providerAdminId: "7",
    queueIds: ["a"],
    roleIds: [],
    grants: ["read"],
    useSharedSender: false,
  },
};
const scope = [...deskKeys("org", "me"), "view", accessKey(account)];
const target = { externalId: "first", version: 3 };

test("only a matching acknowledgement changes read state, without refreshing the list timestamp or reviving invalidated data", async () => {
  const qc = new QueryClient();
  const all = [...scope, "queue", { view: "all" }];
  const unread = [...scope, "queue", { view: "mine", unread: true }];
  const other = [...deskKeys("org", "other"), "view", accessKey(account), "queue", {}];
  const invalid = [...scope, "queue", { view: "mentions" }];
  const original = { ...target, unread: true };
  const newer = { ...original, version: 4 };
  const first = { items: [{ ...original, externalId: "second" }] };
  const data = { pages: [first, { items: [original, newer] }], pageParams: [1, 2] };
  for (const key of [all, unread, other, invalid]) qc.setQueryData(key, data, { updatedAt: 123 });
  await qc.invalidateQueries({ queryKey: invalid, exact: true });
  reflectRead(qc, scope, target);
  expect(qc.getQueryData<typeof data>(all)?.pages[0]).toBe(first);
  expect(qc.getQueryData<typeof data>(all)?.pages[1]?.items).toEqual([{ ...original, unread: false }, newer]);
  expect(qc.getQueryData<typeof data>(unread)?.pages[1]?.items).toEqual([newer]);
  expect(qc.getQueryData(other)).toBe(data);
  expect(qc.getQueryData(invalid)).toBe(data);
  expect(qc.getQueryState(invalid)?.isInvalidated).toBe(true);
  expect(qc.getQueryState(all)?.dataUpdatedAt).toBe(123);
  qc.clear();
});

test("recent support views are bounded in memory and never enter the launch snapshot", () => {
  const qc = new QueryClient();
  const key = (i: number) => [{ externalId: String(i), version: 1 }, "timeline"];
  for (let i = 0; i < 40; i++) qc.setQueryData([...scope, ...key(i)], { subject: "Private" }, { updatedAt: i + 1 });
  qc.setQueryData([...scope, "queue", {}], { pages: [] }, { updatedAt: 41 });
  trimViews(qc, scope, key(0));
  expect(qc.getQueryData([...scope, ...key(0)])).toBeTruthy();
  expect(qc.getQueryData([...scope, ...key(1)])).toBeUndefined();
  expect(qc.getQueryData([...scope, ...key(39)])).toBeTruthy();
  expect(qc.getQueryCache().getAll()).toHaveLength(13);
  expect(pickSnapshotQueries(qc.getQueryCache().getAll())).toHaveLength(0);
  qc.clear();
});

test("a new directory rejects the old app, role or account revision and leaves other operators alone", () => {
  if (!account.policy) throw Error("Fixture must have a support policy");
  const qc = new QueryClient();
  const key = [...scope, target, "timeline"];
  const other = [...deskKeys("org", "other"), ...key.slice(3)];
  const directory = { manage: false, oauth: false, privateInstall: false, items: [account] };
  qc.setQueryData(key, true);
  qc.setQueryData(other, true);
  reconcileViews(qc, "org", "me", directory);
  expect(qc.getQueryData(key)).toBe(true);
  for (const change of [
    { connectionId: "other" },
    { appId: "other" },
    { revision: 8 },
    { enabled: false },
    { policy: undefined },
    { policy: { ...account.policy, queueIds: ["b"] } },
  ]) {
    qc.setQueryData(key, true);
    reconcileViews(qc, "org", "me", { ...directory, items: [{ ...account, ...change }] });
    expect(qc.getQueryData(key)).toBeUndefined();
    expect(qc.getQueryData(other)).toBe(true);
  }
  qc.clear();
});
