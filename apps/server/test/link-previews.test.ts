import { afterEach, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import type { LinkPreview } from "@agenteschat/engine";
import { provePrivacy } from "../../../packages/engine/test/personal-privacy";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(() => t?.close());

const PAGE = "https://news.example.com/story?article=42";
const COVER = "https://news.example.com/cover.jpg";
const REDIRECT = "https://news.example.com/redirect.jpg";
const TOO_LARGE = "https://news.example.com/large.jpg";

/** A fake web with one page; every address asked is recorded. */
function fakeWeb() {
  const asked: string[] = [];
  const http = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    asked.push(url);
    if (url === COVER) {
      const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFElEQVR4nGP4TyJgGNUwqmH4agAAr639H708R/EAAAAASUVORK5CYII=",
        "base64",
      );
      return new Response(png, { headers: { "content-type": "image/png" } });
    }
    if (url === REDIRECT) return Response.redirect("https://intranet.example.com/cover.png");
    if (url === TOO_LARGE)
      return new Response(new Uint8Array(1024 * 1024 + 1), { headers: { "content-type": "image/png" } });
    const cover = url.endsWith("/private-cover") ? REDIRECT : url.endsWith("/large-cover") ? TOO_LARGE : COVER;
    if (url !== PAGE && cover === COVER) return new Response("not here", { status: 404 });
    return new Response(
      `<html><head><meta property="og:title" content="Rockets &amp; ships">
        <meta property="og:site_name" content="Example News">
        <meta property="og:image" content="${cover}"></head><body></body></html>`,
      { headers: { "content-type": "text/html; charset=utf-8" } },
    );
  }) as typeof fetch;
  return { http, asked };
}

test("link previews are off until the operator opts in", async () => {
  const web = fakeWeb();
  t = await createTestServer({ http: web.http, resolveHost: async () => ["93.184.216.34"] });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const sent = await owner(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, {
    method: "POST",
    json: { body: PAGE },
  });
  const { id } = (await sent.json()) as { id: string };
  const query = new URLSearchParams({ url: PAGE, messageId: id });
  const res = await owner(`/api/app/organizations/${orgId}/link-preview?${query}`);
  expect(await res.json()).toEqual({ preview: null });
  expect(web.asked).not.toContain(PAGE);
});

test("GET /link-preview: a member gets what a page says about itself, read once by the server; nobody else does", async () => {
  const web = fakeWeb();
  t = await createTestServer({
    env: { ALLOW_SIGNUP: "true", LINK_PREVIEWS: "true" },
    http: web.http,
    resolveHost: async (host) => (host === "intranet.example.com" ? ["10.1.2.3"] : ["93.184.216.34"]),
  });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const links = [PAGE, "http://news.example.com/story", "https://intranet.example.com/", "https://gone.example.com/"];
  const badCovers = ["https://news.example.com/private-cover", "https://news.example.com/large-cover"];
  const sent = await owner(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, {
    method: "POST",
    json: { body: [...links, ...badCovers].join(" ") },
  });
  const { id: messageId } = (await sent.json()) as { id: string };
  const preview = (b: typeof owner, query: Record<string, string>) =>
    b(`/api/app/organizations/${orgId}/link-preview?${new URLSearchParams(query)}`);
  const ask = (b: typeof owner, url: string) => preview(b, { url, messageId });

  // With no message (an app from before this), or an address that isn't in it, no page is read.
  expect(await (await preview(owner, { url: PAGE })).json()).toEqual({ preview: null });
  expect(await (await ask(owner, "https://news.example.com/elsewhere")).json()).toEqual({ preview: null });
  expect(web.asked.filter((u) => new URL(u).host === "news.example.com")).toEqual([]);

  const res = await ask(owner, PAGE);
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  const payload = (await res.json()) as { preview: LinkPreview & { image: string } };
  expect(payload).toEqual({
    preview: {
      url: PAGE,
      title: "Rockets & ships",
      description: null,
      siteName: "Example News",
      image: expect.stringMatching(
        new RegExp(`^/api/app/organizations/${orgId}/link-preview-thumbnail/${messageId}/[a-f0-9-]+$`),
      ),
      icon: null,
    },
  });
  const image = await owner(payload.preview.image);
  expect(image.status).toBe(200);
  expect(image.headers.get("content-type")).toBe("image/webp");
  expect((await image.arrayBuffer()).byteLength).toBeGreaterThan(0);
  expect((await browser(t)(payload.preview.image)).status).toBe(401);
  expect((await owner(payload.preview.image.replace(messageId, crypto.randomUUID()))).status).toBe(404);
  for (const url of badCovers) {
    expect(await (await ask(owner, url)).json()).toMatchObject({ preview: { title: "Rockets & ships", image: null } });
  }
  expect(web.asked).not.toContain("https://intranet.example.com/cover.png");
  // Kept: neither the page nor its image is requested again.
  await ask(owner, PAGE);
  expect(web.asked.filter((u) => u === PAGE)).toHaveLength(1);
  expect(web.asked.filter((u) => u === COVER)).toHaveLength(1);

  // Nothing to show: not https, a private network, a page that isn't there. Never an error.
  for (const url of links.slice(1)) {
    const none = await ask(owner, url);
    expect(none.status).toBe(200);
    expect(await none.json()).toEqual({ preview: null });
  }
  expect(web.asked).not.toContain("https://intranet.example.com/");
  // No address at all is a bad request.
  expect((await owner(`/api/app/organizations/${orgId}/link-preview`)).status).toBe(400);

  // Signed out, or someone of another workspace: nothing, and the page isn't asked for them.
  expect((await ask(browser(t), PAGE)).status).toBe(401);
  const outsider = browser(t);
  await signUp(outsider, "outsider@example.com");
  expect((await ask(outsider, "https://news.example.com/other")).status).toBe(403);
  expect(web.asked).not.toContain("https://news.example.com/other");
  expect((await outsider(payload.preview.image)).status).toBe(404);
});

test("POST /link-previews: each link as its own GET answers it, whoever asks; a slow site's comes later by its own", async () => {
  const web = fakeWeb();
  const slow = Promise.withResolvers<void>();
  const SLOW = "https://slow.example.com/";
  t = await createTestServer({
    env: { ALLOW_SIGNUP: "true", LINK_PREVIEWS: "true" },
    http: (async (input: string) => {
      if (input === SLOW) await slow.promise;
      return web.http(input === SLOW ? PAGE : input);
    }) as typeof fetch,
    resolveHost: async () => ["93.184.216.34"],
  });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const base = `/api/app/organizations/${orgId}`;
  const post = async (channel: string, body: string) =>
    ((await (await owner(`${base}/channels/${channel}/messages`, { json: { body } })).json()) as { id: string }).id;
  const here = await post(channelId, `${PAGE} ${SLOW}`);
  const secret = (await (
    await owner(`${base}/channels`, { json: { name: "leads", visibility: "private" } })
  ).json()) as { id: string };
  const there = await post(secret.id, PAGE);
  const member = await joinByInvitation(t, owner, orgId, "mara@example.com");
  const links = [
    { url: PAGE, messageId: here },
    { url: SLOW, messageId: here },
    { url: "https://news.example.com/elsewhere", messageId: here },
    { url: PAGE, messageId: there },
  ];
  const ask = async (b: typeof owner) => {
    const res = await b(`${base}/link-previews`, { json: { links } });
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    return ((await res.json()) as { previews: unknown[] }).previews;
  };
  const alone = async (b: typeof owner, link: (typeof links)[number]) =>
    (await b(`${base}/link-preview?${new URLSearchParams(link)}`)).json();
  for (const [who, readsAll] of [
    [owner, true],
    [member, false],
  ] as const) {
    const [page, waiting, elsewhere, private_] = await ask(who);
    expect(page).toMatchObject({ preview: { title: "Rockets & ships" } });
    expect(waiting).toBeNull();
    expect(elsewhere).toEqual({ preview: null });
    expect(private_).toEqual(readsAll ? { preview: expect.objectContaining({ url: PAGE }) } : { preview: null });
    for (const i of [0, 2, 3])
      expect([page, null, elsewhere, private_][i]).toEqual(await alone(who, links[i] as never));
  }
  slow.resolve();
  expect(await alone(member, links[1] as never)).toMatchObject({ preview: { title: "Rockets & ships" } });
  expect((await browser(t)(`${base}/link-previews`, { json: { links } })).status).toBe(401);
  const outsider = browser(t);
  await signUp(outsider, "outsider@example.com");
  expect((await outsider(`${base}/link-previews`, { json: { links } })).status).toBe(403);
});

test("a suspended workspace or a reader who lost channel access cannot reuse a preview", async () => {
  const web = fakeWeb();
  t = await createTestServer({
    env: { LINK_PREVIEWS: "true" },
    http: web.http,
    resolveHost: async () => ["93.184.216.34"],
  });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const email = "reader@example.com";
  const reader = await joinByInvitation(t, owner, orgId, email);
  const [user] = await t.db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email));
  if (!user) throw new Error("Missing reader");
  const membership = and(eq(schema.channelMembers.channelId, channelId), eq(schema.channelMembers.userId, user.id));
  await t.db.insert(schema.channelMembers).values({ orgId, channelId, userId: user.id }).onConflictDoNothing();
  const sent = await owner(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, { json: { body: PAGE } });
  const { id: messageId } = (await sent.json()) as { id: string };
  const path = `/api/app/organizations/${orgId}/link-preview?${new URLSearchParams({ url: PAGE, messageId })}`;
  const bookmark = () =>
    reader(`/api/app/organizations/${orgId}/github-preview/bookmark`, {
      json: { messageId, channelId, threadId: null },
    });
  expect(await (await bookmark()).json()).toEqual({ current: true });
  const response = await reader(path);
  const { preview } = (await response.json()) as { preview: LinkPreview & { image: string } };
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  const picture = await reader(preview.image);
  expect(picture.status).toBe(200);
  // The browser may keep it, and asks again each time: the same bytes, or nothing to who no longer sees the link.
  expect(picture.headers.get("cache-control")).toBe("private, no-cache");
  const kept = { headers: { "if-none-match": picture.headers.get("etag") as string } };
  expect((await reader(preview.image, kept)).status).toBe(304);

  await t.db.update(schema.organizations).set({ standing: "suspended" }).where(eq(schema.organizations.id, orgId));
  expect(await (await reader(path)).json()).toEqual({ preview: null });
  expect((await reader(preview.image)).status).toBe(404);
  await t.db.update(schema.organizations).set({ standing: "active" }).where(eq(schema.organizations.id, orgId));
  expect((await reader(preview.image)).status).toBe(200);

  await t.db.delete(schema.channelMembers).where(membership);
  expect((await bookmark()).status).toBe(403);
  expect(await (await reader(path)).json()).toEqual({ preview: null });
  expect((await reader(preview.image)).status).toBe(404);
  expect((await reader(preview.image, kept)).status).toBe(404);
  expect(web.asked.filter((url) => url === PAGE)).toHaveLength(1);
  expect(web.asked.filter((url) => url === COVER)).toHaveLength(1);
});

provePrivacy(import.meta.path)("personal card previews and their thumbnails are owner-only", async (compare) => {
  const web = fakeWeb();
  t = await createTestServer({
    env: { ALLOW_SIGNUP: "true", LINK_PREVIEWS: "true" },
    http: web.http,
    resolveHost: async () => ["93.184.216.34"],
  });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const reader = await joinByInvitation(t, owner, orgId, "reader@example.com");
  const path = `/api/app/organizations/${orgId}`;
  const visible = await owner(`${path}/channels/${channelId}/messages`, { method: "POST", json: { body: PAGE } });
  expect(visible.status).toBe(201);
  const made = await owner(`${path}/agents`, { json: { name: "Personal", handle: "personal", scope: "personal" } });
  expect(made.status).toBe(201);
  const agent = (await made.json()) as { id: string };
  const messageId = Bun.randomUUIDv7();
  await t.db.insert(schema.messages).values({
    id: messageId,
    orgId,
    channelId,
    authorType: "agent",
    authorAgentId: agent.id,
    body: PAGE,
    meta: { approvalId: crypto.randomUUID() },
  });
  const bookmarkPath = path + "/github-preview/bookmark";
  const json = { messageId, channelId, threadId: null };
  expect(await (await owner(bookmarkPath, { json })).json()).toEqual({ current: true });
  expect((await reader(bookmarkPath, { json })).status).toBe(404);
  const previewPath = `${path}/link-preview?${new URLSearchParams({ messageId, url: PAGE })}`;
  const mine = (await (await owner(previewPath)).json()) as { preview: LinkPreview };
  const theirs = await (await reader(previewPath)).json();
  compare(mine, theirs, "Rockets & ships");
  expect(theirs).toEqual({ preview: null });
  const thumb = mine.preview.image;
  if (!thumb) throw new Error("Missing owner thumbnail");
  expect((await owner(thumb)).headers.get("content-type")).toBe("image/webp");
  expect((await reader(thumb)).status).toBe(404);
});

test("suppressing one pasted reference leaves its words and the next card intact", async () => {
  const asked: string[] = [];
  t = await createTestServer({
    env: { LINK_PREVIEWS: "true" },
    http: Object.assign(
      async (url: Parameters<typeof fetch>[0]) => {
        asked.push(String(url));
        return Response.json({ title: "Example" });
      },
      { preconnect: fetch.preconnect },
    ),
  });
  const owner = browser(t);
  await signUp(owner, "author@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const root = "/api/app/organizations/" + orgId;
  const first = "https://github.com/example/demo/issues/1",
    second = first + "2";
  const body = first + " " + second;
  const sent = await owner(root + "/channels/" + channelId + "/messages", {
    json: { body, suppressedPreviews: [first, first + "3"] },
  });
  const message = (await sent.json()) as { id: string; body: string };
  expect(message.body).toBe(body);
  const get = async (url: string) =>
    (await owner(root + "/link-preview?" + new URLSearchParams({ url, messageId: message.id }))).json();
  expect(await get(first)).toEqual({ preview: null });
  expect(await get(second + "#issuecomment-33")).toEqual({ preview: null });
  expect(await get(second)).toMatchObject({ preview: { title: "Example" } });
  expect(asked).toEqual(["https://api.github.com/repos/example/demo/issues/12"]);
});

test("GitHub card mode is personal while permission to disable a workspace is restricted", async () => {
  const url = "https://github.com/demo/repo/issues/2";
  let requests = 0;
  t = await createTestServer({
    env: { ALLOW_SIGNUP: "true", LINK_PREVIEWS: "true" },
    http: Object.assign(
      async () => {
        requests++;
        return Response.json({ title: "Issue 2" });
      },
      { preconnect: fetch.preconnect },
    ),
  });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const member = await joinByInvitation(t, owner, orgId, "member@example.com");
  const base = `/api/app/organizations/${orgId}`;
  const path = base + "/github-preview";
  expect(await (await member(path)).json()).toMatchObject({
    enabled: true,
    mode: "auto",
    linked: false,
    expiresAt: null,
  });
  expect((await member(path, { method: "PATCH", json: { enabled: false } })).status).toBe(403);
  expect(await (await owner(path, { method: "PATCH", json: { mode: "compact" } })).json()).toMatchObject({
    mode: "compact",
  });
  expect(await (await member(path)).json()).toMatchObject({ mode: "auto" });
  const sent = await owner(`${base}/channels/${channelId}/messages`, { method: "POST", json: { body: url } });
  const { id: messageId } = (await sent.json()) as { id: string };
  const get = () => owner(base + "/link-preview?" + new URLSearchParams({ url, messageId }));
  const card = await get();
  expect(card.headers.get("cache-control")).toBe("private, no-store");
  expect(await card.json()).toMatchObject({ preview: { title: "Issue 2", compact: true, githubTasks: [] } });
  const before = requests;
  expect((await owner(path, { method: "PATCH", json: { enabled: false } })).status).toBe(200);
  expect(await (await member(path)).json()).toMatchObject({ enabled: false });
  expect(await (await get()).json()).toEqual({ preview: null });
  expect(requests).toBe(before);
});

test("a saved reference never follows a replacement link or a deleted message", async () => {
  t = await createTestServer({});
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const base = `/api/app/organizations/${orgId}`;
  const sent = await owner(`${base}/channels/${channelId}/messages`, {
    json: { body: "https://github.com/acme/app/issues/1" },
  });
  const { id: messageId } = (await sent.json()) as { id: string };
  const bookmark = async (revision?: string) =>
    (
      await owner(base + "/github-preview/bookmark", { json: { messageId, channelId, threadId: null, revision } })
    ).json();
  expect(await bookmark()).toEqual({ current: true });
  const editedAt = new Date();
  await t.db
    .update(schema.messages)
    .set({ editedAt, body: "https://github.com/acme/app/issues/2" })
    .where(eq(schema.messages.id, messageId));
  expect(await bookmark()).toEqual({ current: false });
  expect(await bookmark(editedAt.toISOString())).toEqual({ current: true });
  await t.db.update(schema.messages).set({ deletedAt: new Date() }).where(eq(schema.messages.id, messageId));
  expect(await bookmark(editedAt.toISOString())).toEqual({ current: false });
});

test("a public GitHub discussion cannot keep serving its Open Graph card after access is removed", async () => {
  const url = "https://github.com/demo/repo/discussions/9";
  let visible = true;
  t = await createTestServer({
    env: { ALLOW_SIGNUP: "true", LINK_PREVIEWS: "true" },
    resolveHost: async () => ["93.184.216.34"],
    http: Object.assign(
      async () =>
        visible
          ? new Response("<html><head><title>Synthetic discussion</title></head></html>", {
              headers: { "content-type": "text/html" },
            })
          : new Response(null, { status: 404 }),
      { preconnect: fetch.preconnect },
    ),
  });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const base = `/api/app/organizations/${orgId}`;
  const sent = await owner(`${base}/channels/${channelId}/messages`, { method: "POST", json: { body: url } });
  const { id: messageId } = (await sent.json()) as { id: string };
  const preview = async () => (await owner(`${base}/link-preview?${new URLSearchParams({ url, messageId })}`)).json();
  expect(await preview()).toMatchObject({ preview: { title: "Synthetic discussion" } });
  visible = false;
  expect(await preview()).toEqual({ preview: null });
});
