import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type ApiClient, ApiError } from "@agenteschat/client";
import { act, cleanup } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

/* A page's route asks for what the page opens with before it opens (its link's hover, its click): the page then finds
   every one of those reads, and asks for none again. */

afterEach(() => {
  cleanup();
  localStorage.clear();
});

type Calls = Map<string, number>;
/** Counts each read by its method and what it asked for. */
function counted(api: ApiClient) {
  const calls: Calls = new Map();
  const count = (
    part: "threads" | "issues" | "artifacts" | "calendar" | "notifications" | "missions" | "orgs",
    names: string[],
  ) => {
    const target = api[part] as unknown as Record<string, (...args: unknown[]) => unknown>;
    for (const name of names) {
      const own = target[name]?.bind(target);
      if (!own) throw new Error(`no ${part}.${name}`);
      target[name] = (...args) => {
        const key = `${part}.${name} ${JSON.stringify(args.slice(1))}`;
        calls.set(key, (calls.get(key) ?? 0) + 1);
        return own(...args);
      };
    }
  };
  count("threads", ["list"]);
  count("issues", ["list", "columns", "projects", "sprints"]);
  count("orgs", ["issuesView"]);
  count("artifacts", ["page", "folders"]);
  count("calendar", ["range"]);
  count("notifications", ["list"]);
  count("missions", ["list"]);
  return calls;
}
const since = (before: Calls, now: Calls) =>
  new Map([...now].flatMap(([k, n]) => (n > (before.get(k) ?? 0) ? [[k, n - (before.get(k) ?? 0)] as const] : [])));

/** Somewhere that asks for none of the pages' lists. */
const ELSEWHERE = `/org/${ORG_ID}/settings/appearance`;
async function start(path = ELSEWHERE) {
  const api = createFakeApi(seedState());
  const calls = counted(api);
  const app = await renderApp(path, { api, fresh: true });
  await settle(6);
  return { ...app, api, calls };
}
/** Where a link of the workspace goes, by the route: the router types each address apart. */
type Go = never;
const params = { orgId: ORG_ID };

const PAGES: [name: string, to: Go, asks: RegExp[]][] = [
  ["Threads", { to: "/org/$orgId/threads", params } as never, [/^threads\.list \[\{"tab":"following"\}\]/]],
  [
    "a channel's threads",
    { to: "/org/$orgId/threads", params, search: { channel: ENG_ID } } as never,
    [new RegExp(`^threads\\.list .*"tab":"all","channelId":"${ENG_ID}"`)],
  ],
  [
    "the missions",
    { to: "/org/$orgId/threads", params, search: { tab: "missions" } } as never,
    [/^missions\.list .*"open"/, /^missions\.list .*"closed"/],
  ],
  [
    "Tarefas",
    { to: "/org/$orgId/issues", params } as never,
    [/^issues\.list \[\{\}\]/, /^issues\.columns/, /^issues\.projects/, /^issues\.sprints/, /^orgs\.issuesView/],
  ],
  [
    "my tasks",
    { to: "/org/$orgId/issues", params, search: { scope: "mine" } } as never,
    [/^issues\.list \[\{"mine":true\}\]/, /^issues\.columns/],
  ],
  [
    "Drive",
    { to: "/org/$orgId/drive", params } as never,
    [/^artifacts\.page \[\{"folderId":null\}/, /^artifacts\.folders/],
  ],
  [
    "a conversation's files",
    { to: "/org/$orgId/drive", params, search: { in: ENG_ID } } as never,
    [new RegExp(`^artifacts\\.page \\[\\{"channelIds":\\["${ENG_ID}"\\]\\}`)],
  ],
  ["Calendário", { to: "/org/$orgId/calendar", params } as never, [/^calendar\.range/]],
  [
    "the calendar on a day",
    { to: "/org/$orgId/calendar", params, search: { day: "2026-03-10" } } as never,
    [/^calendar\.range \["2026-03-(09|10|08)T/],
  ],
  ["the inbox", { to: "/org/$orgId/notifications", params } as never, [/^notifications\.list .*"filter":"forYou"/]],
  [
    "the inbox on a filter and a scope",
    { to: "/org/$orgId/notifications", params, search: { filter: "all", scope: "agent" } } as never,
    [/^notifications\.list .*"scope":"agent","filter":"all"/],
  ],
  [
    "Início",
    { to: "/org/$orgId/home", params } as never,
    [
      /^notifications\.list .*"waiting"/,
      /^notifications\.list .*"all"/,
      /^missions\.list .*"active"/,
      /^missions\.list .*"limit":50/,
    ],
  ],
];

describe("asked ahead of its page", () => {
  for (const [name, to, asks] of PAGES)
    test(`${name}: its link's hover asks for its lists, and the page for none of them again`, async () => {
      const { router, calls } = await start();
      const before = new Map(calls);
      await act(async () => void (await router.preloadRoute(to as never)));
      await settle(4);
      const ahead = since(before, calls);
      // Read by the hover, or fresh already from the shell; each once.
      for (const ask of asks)
        expect({ ask, read: [...calls.keys()].some((k) => ask.test(k)) }).toEqual({ ask, read: true });
      expect(ahead.size).toBeGreaterThan(0);
      expect([...ahead.values()].every((n) => n === 1)).toBe(true);
      // The pointer comes back over it: everything is fresh.
      await act(async () => void (await router.preloadRoute(to as never)));
      const hovered = new Map(calls);
      await act(async () => void (await router.navigate(to)));
      await settle(8);
      const byPage = since(hovered, calls);
      expect([...byPage.keys()].filter((k) => ahead.has(k) || asks.some((ask) => ask.test(k)))).toEqual([]);
    });

  for (const [name, path, ask] of [
    ["Threads", "threads", /^threads\.list/],
    ["Tarefas", "issues", /^issues\.list/],
    ["Drive", "drive", /^artifacts\.page/],
    ["the inbox", "notifications", /^notifications\.list .*"forYou"/],
  ] as const)
    test(`${name}, opened by its address, reads its list once`, async () => {
      const { calls } = await start(`/org/${ORG_ID}/${path}`);
      expect([...calls].filter(([k]) => ask.test(k)).map(([, n]) => n)).toEqual([1]);
    });

  test("a page whose address changes while it is open is left to ask for itself", async () => {
    const { router, calls } = await start(`/org/${ORG_ID}/notifications`);
    const before = new Map(calls);
    await act(
      async () =>
        void (await router.navigate({ to: "/org/$orgId/notifications", params, search: { filter: "all" } } as never)),
    );
    await settle(4);
    expect([...since(before, calls).values()]).toEqual([1]);
  });
});

describe("a read that is refused", () => {
  const refuse = (status: number) => async () => {
    throw new ApiError(status, "refused", "no");
  };

  test("ahead of its page it says nothing; the page asks again and says it", async () => {
    const { api, router, container } = await start();
    api.threads.list = refuse(403) as never;
    await act(async () => void (await router.preloadRoute({ to: "/org/$orgId/threads", params } as never)));
    await settle(4);
    expect(router.state.location.pathname).toBe(ELSEWHERE);
    expect(document.querySelector("[role=alert]")).toBeNull();
    let asked = 0;
    api.threads.list = (async () => {
      asked += 1;
      throw new ApiError(403, "refused", "no");
    }) as never;
    await act(async () => void (await router.navigate({ to: "/org/$orgId/threads", params } as never)));
    await settle(6);
    expect(asked).toBe(1);
    expect(container.querySelector(".shell__main .error-state")).toBeTruthy();
  });

  test("an ended session sends no one to the sign-in for passing over a link, and does once the page opens", async () => {
    const { api, router } = await start();
    api.threads.list = refuse(401) as never;
    await act(async () => void (await router.preloadRoute({ to: "/org/$orgId/threads", params } as never)));
    await settle(4);
    expect(router.state.location.pathname).toBe(ELSEWHERE);
    // The session is over for the whole app, not for one read.
    api.account.me = async () => null;
    await act(async () => void (await router.navigate({ to: "/org/$orgId/threads", params } as never)));
    await settle(8);
    expect(router.state.location.pathname).toBe("/login");
  });
});

test("a suspended workspace, and one I'm not in, are asked for nothing", async () => {
  const state = seedState();
  const org = state.me?.organizations[0];
  if (org) org.standing = { state: "suspended" } as typeof org.standing;
  const api = createFakeApi(state);
  const calls = counted(api);
  const { router } = await renderApp(ELSEWHERE, { api, fresh: true });
  await settle(4);
  const before = new Map(calls);
  for (const orgId of [ORG_ID, "00000000-0000-4000-8000-00000000dead"])
    await act(async () => void (await router.preloadRoute({ to: "/org/$orgId/threads", params: { orgId } } as never)));
  await settle(4);
  expect([...since(before, calls).keys()]).toEqual([]);
});
