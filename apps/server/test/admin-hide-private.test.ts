import { afterEach, beforeEach, expect, test } from "bun:test";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

// "Hide private channels I'm not in" (ADR 0151 addendum of 2026-12-14): an administrator's view filter. It hides the
// channels they see only as an administrator from search, and never changes what the server allows.

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer({ reply: () => ({ chunks: ["ok"] }) });
});
afterEach(() => t.close());

type B = ReturnType<typeof browser>;
type Me = { organizations: { id: string; chatPrefs?: { hideAdminChannels?: boolean } }[] };
type Listed = { id: string; isMember: boolean; seenAsAdmin?: boolean };

async function workspace() {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const ana = await joinByInvitation(t, owner, orgId, "ana@example.com");
  const adm = await joinByInvitation(t, owner, orgId, "adm@example.com", { role: "admin" });
  const api = (b: B, path: string, init?: Parameters<B>[1]) => b(`/api/app/organizations/${orgId}${path}`, init);
  const { members } = (await (await api(owner, "/members")).json()) as {
    members: { userId: string; email: string }[];
  };
  const admId = members.find((m) => m.email === "adm@example.com")?.userId ?? "";
  const made = async (b: B, json: Record<string, unknown>) =>
    ((await (await api(b, "/channels", { json })).json()) as { id: string }).id;
  // Private, Ana's alone: the administrator sees it only as one.
  const secret = await made(ana, { name: "secreto", visibility: "private" });
  // Private, with the administrator in it.
  const shared = await made(ana, { name: "compartido", visibility: "private" });
  await api(ana, `/channels/${shared}/members`, { json: { userId: admId } });
  // Private, limited to a role the administrator holds: reached through its audience.
  const { id: role } = (await (await api(owner, "/roles", { json: { name: "Soporte", color: "teal" } })).json()) as {
    id: string;
  };
  // The roles a person holds are given whole: the administrator keeps Admin beside it.
  const { roles } = (await (await api(owner, "/roles")).json()) as { roles: { id: string; permissions: string[] }[] };
  const admin = roles.find((r) => r.permissions.includes("administrator"))?.id;
  await api(owner, `/members/${admId}/roles`, { method: "PUT", json: { roleIds: [admin, role] } });
  const team = await made(owner, { name: "soporte", visibility: "private", audienceRoleIds: [role] });
  // Public, nobody's but Ana's.
  const open = await made(ana, { name: "abierto", visibility: "public" });
  for (const [b, id] of [
    [ana, secret],
    [ana, shared],
    [owner, team],
    [ana, open],
  ] as const)
    await api(b, `/channels/${id}/messages`, { json: { body: "zanahoria morada" } });
  await t.drain();
  return { orgId, owner, ana, adm, api, secret, shared, team, open };
}

test("the choice is the person's, per workspace, off by default, and turns on and off", async () => {
  const { orgId, adm, ana, api } = await workspace();
  const prefs = async (b: B) =>
    ((await (await b("/api/app/me")).json()) as Me).organizations.find((o) => o.id === orgId)?.chatPrefs ?? {};
  expect((await prefs(adm)).hideAdminChannels).toBeUndefined();
  const on = await api(adm, "/me/chat", { method: "PUT", json: { hideAdminChannels: true } });
  expect(on.status).toBe(200);
  expect(await on.json()).toMatchObject({ hideAdminChannels: true });
  expect((await prefs(adm)).hideAdminChannels).toBe(true);
  // Ana's stay hers.
  expect((await prefs(ana)).hideAdminChannels).toBeUndefined();
  expect((await api(adm, "/me/chat", { method: "PUT", json: { hideAdminChannels: "yes" } })).status).toBe(400);
  await api(adm, "/me/chat", { method: "PUT", json: { hideAdminChannels: false } });
  expect((await prefs(adm)).hideAdminChannels).toBe(false);
});

test("on, search leaves out only the channels seen as an administrator; off, it finds them as before", async () => {
  const { adm, api, secret, shared, team, open } = await workspace();
  const found = async () => {
    const { hits } = (await (await api(adm, "/search?q=zanahoria")).json()) as { hits: { channelIds: string[] }[] };
    return new Set(hits.flatMap((h) => h.channelIds));
  };
  const before = await found();
  for (const id of [secret, shared, team, open]) expect(before.has(id)).toBe(true);

  await api(adm, "/me/chat", { method: "PUT", json: { hideAdminChannels: true } });
  const hidden = await found();
  expect(hidden.has(secret)).toBe(false);
  // Member, audience role and public channels always show.
  for (const id of [shared, team, open]) expect(hidden.has(id)).toBe(true);
  // Asked for by name (`in:`), it is searched: the filter is a view, never a wall.
  const named = (await (await api(adm, `/search?q=zanahoria&in=${secret}`)).json()) as { hits: unknown[] };
  expect(named.hits.length).toBeGreaterThan(0);

  await api(adm, "/me/chat", { method: "PUT", json: { hideAdminChannels: false } });
  expect((await found()).has(secret)).toBe(true);
});

test("on, permissions don't change: the list still marks it, it still opens and still joins", async () => {
  const { adm, api, secret, shared, team } = await workspace();
  await api(adm, "/me/chat", { method: "PUT", json: { hideAdminChannels: true } });
  const { channels } = (await (await api(adm, "/channels")).json()) as { channels: Listed[] };
  expect(channels.find((c) => c.id === secret)).toMatchObject({ isMember: false, seenAsAdmin: true });
  expect(channels.find((c) => c.id === shared)).toMatchObject({ isMember: true, seenAsAdmin: false });
  expect(channels.find((c) => c.id === team)).toMatchObject({ seenAsAdmin: false });
  expect((await api(adm, `/channels/${secret}/messages`)).status).toBe(200);
  expect((await api(adm, `/channels/${secret}/join`, { method: "POST", json: {} })).status).toBeLessThan(300);
  const after = (await (await api(adm, "/channels")).json()) as { channels: Listed[] };
  expect(after.channels.find((c) => c.id === secret)).toMatchObject({ isMember: true, seenAsAdmin: false });
});

test("on, Settings › Channels (ADR 0309) still lists every channel: a management view, not a browsing one", async () => {
  const { adm, api, secret, shared, team, open } = await workspace();
  await api(adm, "/me/chat", { method: "PUT", json: { hideAdminChannels: true } });
  const res = await api(adm, "/channel-overview");
  expect(res.status).toBe(200);
  const { channels } = (await res.json()) as { channels: { id: string }[] };
  const ids = new Set(channels.map((c) => c.id));
  for (const id of [secret, shared, team, open]) expect(ids.has(id)).toBe(true);
});
