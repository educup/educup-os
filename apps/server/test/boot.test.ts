import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { sql } from "@agenteschat/db";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { BOOT_PARTS, type BootPart, bootPartPath, DEFAULT_BOOT_PARTS, partRoute } from "../src/routes/app/boot";
import { type Browser, browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
let orgId: string;
let general: string;
let secret: string;
let dm: string;
/** The owner; Bruno, a member with a personal agent and a private channel; Carla, a member with neither. */
let people: { owner: Browser; bruno: Browser; carla: Browser };

beforeAll(async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  const owner = browser(t);
  await signUp(owner, "boot@example.com");
  const seeded = await seedOrg(owner);
  orgId = seeded.orgId;
  general = seeded.channelId;
  const bruno = await joinByInvitation(t, owner, orgId, "bruno@example.com");
  const carla = await joinByInvitation(t, owner, orgId, "carla@example.com");
  people = { owner, bruno, carla };
  const post = async (b: Browser, path: string, body: object) => {
    const res = await b(`/api/app/organizations/${orgId}${path}`, { json: body });
    if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
    return (await res.json()) as Record<string, never>;
  };
  await post(bruno, "/agents", { name: "Dot", handle: "dot", scope: "personal", instructions: "Só minhas." });
  const channel = (await post(owner, "/channels", { name: "diretoria", visibility: "private" })) as { id?: string };
  secret = channel.id ?? (channel as { channel?: { id: string } }).channel?.id ?? "";
  const me = (await (await carla("/api/app/me")).json()) as { user: { id: string } };
  const opened = (await post(bruno, "/dms", { userId: me.user.id })) as { channelId?: string };
  dm = opened.channelId ?? "";
  const root = (await post(owner, `/channels/${general}/messages`, { body: "Bom dia, @bruno" })) as { id?: string };
  const rootId = root.id ?? (root as { message?: { id: string } }).message?.id;
  await post(bruno, `/channels/${general}/messages`, { body: "Bom dia!", threadId: rootId });
  await post(owner, `/channels/${general}/pins/${rootId}`, {});
  await post(owner, `/channels/${secret}/messages`, { body: "Só entre nós" });
  await post(bruno, `/channels/${dm}/messages`, { body: "Oi, Carla" });
  await post(owner, "/wiki/pages", { title: "Férias", body: "Como pedir." });
  // One moment for a boot and for the routes read after it: a model's price changes with the hour.
  setSystemTime(new Date());
});
afterAll(async () => {
  setSystemTime();
  await t.close();
});

type Boot = { parts: Record<string, { status: number; body: unknown }> };
const ALL = Object.keys(BOOT_PARTS) as BootPart[];
const bootOf = async (b: Browser, query = "") => {
  const res = await b(`/api/app/organizations/${orgId}/boot${query}`);
  expect(res.status).toBe(200);
  return (await res.json()) as Boot;
};

/** Each part of one boot beside its own route's answer, to the byte. */
async function compare(b: Browser, channelId: string, personal: boolean, people = true) {
  const query = `${personal ? "&personal=1" : ""}${people ? "" : "&people=0"}`;
  const boot = await bootOf(b, `?parts=${ALL.join(",")}&channelId=${channelId}${query}`);
  expect(Object.keys(boot.parts).sort()).toEqual([...ALL].sort());
  const statuses: Record<string, number> = {};
  for (const part of ALL) {
    const own = await b(`/api/app${bootPartPath(part, { orgId, channelId, personal, people })}`);
    const answered = boot.parts[part];
    expect({ part, status: answered?.status, body: JSON.stringify(answered?.body) }).toEqual({
      part,
      status: own.status,
      body: await own.text(),
    });
    statuses[part] = own.status;
  }
  return { statuses, boot };
}

test("each part is, to the byte, what its own route answers: the owner, on an open channel", async () => {
  const { statuses, boot } = await compare(people.owner, general, true);
  expect(Object.entries(statuses).filter(([, status]) => status !== 200)).toEqual([]);
  expect(JSON.stringify(boot.parts.messages)).toContain("Bom dia, @bruno");
  expect(JSON.stringify(boot.parts.pins)).toContain("Bom dia, @bruno");
});

test("the same for a member: what they may not read is refused in its part, with their own agents alone", async () => {
  const { statuses, boot } = await compare(people.bruno, dm, true);
  // The installation's owner's alone, and who may invite's.
  expect(statuses.speechKey).toBe(404);
  expect(statuses.messages).toBe(200);
  expect(JSON.stringify(boot.parts.agents?.body)).toContain("Só minhas.");
});

test("a channel one isn't in answers nothing of it, as its routes", async () => {
  const { statuses, boot } = await compare(people.carla, secret, true);
  for (const part of [
    "messages",
    "threads",
    "threadLines",
    "archivedThreadLines",
    "channelMembers",
    "pins",
    "channelWorking",
  ])
    expect({ part, refused: (statuses[part] ?? 0) >= 403 }).toEqual({ part, refused: true });
  const all = JSON.stringify(boot);
  expect(all).not.toContain("diretoria");
  expect(all).not.toContain("Só entre nós");
  expect(all).not.toContain("Só minhas.");
});

test("the short lists are the whole ones', less what a first screen doesn't show", async () => {
  type Thread = { id: string; participants: unknown[] };
  type Page = { slug: string; title: string; folder: string; tags: string[] };
  for (const b of [people.owner, people.bruno, people.carla]) {
    const { parts } = await bootOf(b, `?parts=threads,threadLines,wikiPages,wikiTitles&channelId=${general}`);
    const whole = parts.threads?.body as { threads: Thread[] };
    expect(whole.threads.length).toBeGreaterThan(0);
    expect(parts.threadLines?.body).toEqual({
      ...whole,
      threads: whole.threads.map((x) => ({ ...x, participants: x.participants.slice(0, 4) })),
    });
    const pages = (parts.wikiPages?.body as { pages: Page[] } | undefined)?.pages ?? [];
    expect(pages.length).toBeGreaterThan(0);
    expect(parts.wikiTitles?.body).toEqual({
      pages: pages.map(({ slug, title, folder, tags }) => ({ slug, title, folder, tags })),
    });
  }
});

test("the channels without their people are the same channels", async () => {
  type Channel = { personIds?: string[]; personCount?: number };
  for (const b of [people.owner, people.bruno, people.carla]) {
    const [whole, short] = await Promise.all(
      ["", "&people=0"].map(async (query) => {
        const { parts } = await bootOf(b, `?parts=channels${query}`);
        return (parts.channels?.body as { channels: Channel[] } | undefined)?.channels;
      }),
    );
    expect(whole?.some((c) => c.personCount === 2 && c.personIds?.length === 2)).toBe(true);
    expect(short).toEqual(whole?.map(({ personIds: _, personCount: __, ...c }) => c) ?? []);
  }
  await compare(people.bruno, general, true, false);
});

test("without `personal`, the lists as an older app reads them", async () => {
  const { boot } = await compare(people.carla, general, false);
  expect(JSON.stringify(boot.parts.agents?.body)).not.toContain("Dot");
});

test("an app from before the other parts gets the ones it knows, gzipped", async () => {
  const res = await people.owner(`/api/app/organizations/${orgId}/boot`, { headers: { "accept-encoding": "gzip" } });
  expect(res.headers.get("content-encoding")).toBe("gzip");
  const boot = JSON.parse(new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await res.arrayBuffer())))) as Boot;
  expect(Object.keys(boot.parts)).toEqual([
    "channels",
    "dms",
    "agents",
    "formerAgents",
    "members",
    "roles",
    "agentStatus",
    "working",
    "approvals",
    "notificationCount",
    "unreadThreads",
    "machineOutages",
    "sidebarView",
  ]);
  expect(Object.keys(boot.parts)).toEqual(DEFAULT_BOOT_PARTS);
});

test("only the parts asked for: unknown names are left out, and a conversation's without its id", async () => {
  const boot = await bootOf(people.owner, "?parts=dms,channels,nothing,messages");
  expect(Object.keys(boot.parts).sort()).toEqual(["channels", "dms"]);
  const bad = await people.owner(`/api/app/organizations/${orgId}/boot?channelId=nope`);
  expect(bad.status).toBe(400);
});

test("nobody signed in, a stranger, or a workspace one isn't in, gets one refusal", async () => {
  const path = `/api/app/organizations/${orgId}/boot?parts=me,channels`;
  expect((await t.app.request(path)).status).toBe(401);
  const stranger = browser(t);
  await signUp(stranger, "stranger@example.com");
  expect((await stranger(path)).status).toBe(404);
  // A watch's grant never opened it.
  const watch = await t.app.request(path, { headers: { "x-wear-grant": "x" } });
  expect(watch.status).toBe(403);
});

test("no part goes through the whole app again: each one's own handler answers it", async () => {
  const request = t.app.request;
  let requests = 0;
  t.app.request = ((...args: Parameters<typeof request>) => {
    requests++;
    return request(...args);
  }) as typeof request;
  try {
    const boot = await bootOf(people.owner, `?parts=${ALL.join(",")}&channelId=${general}`);
    expect(Object.keys(boot.parts)).toHaveLength(ALL.length);
  } finally {
    t.app.request = request;
  }
  expect(requests).toBe(1);
});

test("a gate this file doesn't know puts the part back through the whole app", () => {
  const api = (gated: boolean) => {
    const made = new OpenAPIHono();
    if (gated) made.use("/app/organizations/:orgId/dms", async (_, next) => next());
    made.openapi(
      createRoute({
        method: "get",
        path: "/app/organizations/{orgId}/dms",
        request: { params: z.object({ orgId: z.uuid() }) },
        responses: { 200: { description: "" } },
      }),
      (c) => c.json({}),
    );
    return made;
  };
  expect(partRoute(api(false), "dms")?.route).toBe("GET /api/app/organizations/:orgId/dms");
  expect(partRoute(api(true), "dms")).toBeNull();
  expect(partRoute(api(false), "channels")).toBeNull();
});

// Last: it breaks the wiki.
test("a part that fails says what its route says, and the others answer", async () => {
  await t.db.execute(sql`alter table wiki_pages rename to wiki_pages_away`);
  const boot = await bootOf(people.owner, "?parts=wikiPages,channels");
  const own = await people.owner(`/api/app/organizations/${orgId}/wiki/pages`);
  expect(own.status).toBe(500);
  expect(boot.parts.wikiPages).toEqual({ status: 500, body: await own.json() });
  expect(boot.parts.channels?.status).toBe(200);
});
