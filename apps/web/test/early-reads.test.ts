import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError, createApiClient, keys, PART_PATHS } from "@agenteschat/client";
import { QueryClient } from "@tanstack/react-query";
import { dropEarlyOnSignOut, dropEarlyUnlessSignedIn, EARLY_MAX_MS, earlyReads } from "@/lib/early-reads";
import { prefetchChannel, prefetchShell } from "@/lib/prefetch";

const INDEX = readFileSync(join(import.meta.dir, "../index.html"), "utf8");
const ORG = "/api/app/organizations/o1";
const ACCOUNT = ["/api/app/auth-config", "/api/app/me", "/api/instance"];

type Answer = { status: number; body: unknown };
/** A server that answers a boot's parts from `parts` (200 and `{}` unless said) and any other read with `{}`. */
const server =
  (parts: Record<string, Answer | undefined> = {}) =>
  (url: string): Response => {
    const names = new URL(url, "https://app.example.com").searchParams.get("parts")?.split(",");
    if (!names) return Response.json({});
    const all = names.flatMap((n) => (n in parts && !parts[n] ? [] : [[n, parts[n] ?? { status: 200, body: {} }]]));
    return Response.json({ parts: Object.fromEntries(all) });
  };

/** What index.html asks for at this address, before any of the app's code. */
function asked(address: string, over: { unknownHost?: boolean; answer?: (url: string) => Response } = {}) {
  const { pathname, search, href } = new URL(address, "https://app.example.com");
  const doc = new DOMParser().parseFromString(INDEX, "text/html");
  if (over.unknownHost) doc.documentElement.setAttribute("data-unknown-host", "");
  const win: { __agentesEarly?: Map<string, Promise<Response>> } = {};
  const calls: { url: string; init: RequestInit }[] = [];
  const answer = over.answer ?? server();
  const globals = {
    window: win,
    document: doc,
    location: { href, pathname, search, hash: "", reload: () => {} },
    navigator: { languages: ["en"], language: "en" },
    localStorage: { getItem: () => null },
    sessionStorage: { getItem: () => null, setItem: () => {} },
    matchMedia: () => ({ matches: false }),
    addEventListener: () => {},
    fetch: (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve(answer(url));
    },
  };
  for (const script of doc.querySelectorAll("script:not([src])"))
    new Function(...Object.keys(globals), script.textContent ?? "")(...Object.values(globals));
  window.__agentesEarly = win.__agentesEarly;
  return { calls, urls: calls.map((c) => c.url) };
}

/** The app's client on this page, and what it sends besides what index.html asked. */
function client(answer: (url: string) => Response = () => Response.json({})) {
  const sent: string[] = [];
  const api = createApiClient({
    early: earlyReads,
    channelPeople: false,
    fetch: async (url, init) => {
      sent.push(`${init?.method ?? "GET"} ${url}`);
      return answer(String(url));
    },
  });
  return { api, sent };
}
const soon = () => new Promise((done) => setTimeout(done, 10));
const partsOf = (urls: string[]) =>
  urls.flatMap((url) => new URL(url, "https://app.example.com").searchParams.get("parts")?.split(",") ?? []);

const now = performance.now;
beforeEach(() => {
  performance.now = () => 100;
});
afterEach(() => {
  performance.now = now;
  earlyReads.drop();
});

describe("what the address names is asked in the first HTML", () => {
  test("a channel's: the account, the conversation and the shell, each boot in one read", () => {
    const { urls } = asked("/org/o1/c/c1");
    expect(urls.slice(0, 3)).toEqual(ACCOUNT);
    expect(urls.slice(3).map((url) => url.split("&parts=")[0])).toEqual([
      `${ORG}/boot?channelId=c1`,
      `${ORG}/boot?personal=1&people=0`,
    ]);
  });

  test("another page of a workspace: the account and the shell; outside one, the account", () => {
    for (const page of ["home", "dm/agent/a1"])
      expect(asked(`/org/o1/${page}`).urls.map((url) => url.split("&parts=")[0])).toEqual([
        ...ACCOUNT,
        `${ORG}/boot?personal=1&people=0`,
      ]);
    expect(asked("/login").urls).toEqual(ACCOUNT);
  });

  test("as the browser's own session, and nothing that writes", () => {
    for (const { init } of asked("/org/o1/c/c1").calls) {
      expect(init.credentials).toBe("same-origin");
      expect(init.method).toBeUndefined();
    }
  });

  test("nothing where the browser may move to another account first, nor on a host the server doesn't know", () => {
    expect(asked("/org/o1/c/c1?as=u2").urls).toEqual([]);
    expect(asked("/org/o1/notifications?open=n1&as=u2").urls).toEqual([]);
    expect(asked("/org/o1/c/c1", { unknownHost: true }).urls).toEqual([]);
  });

  test("the wiki's whole list, only where the wiki opens: every other screen has its pages' titles", () => {
    const asks = (address: string) => {
      const parts = partsOf(asked(address).urls);
      return [parts.includes("wikiTitles"), parts.includes("wikiPages")];
    };
    for (const address of ["/org/o1/wiki", "/org/o1/wiki/ferias"]) expect(asks(address)).toEqual([true, true]);
    for (const address of ["/org/o1/c/c1", "/org/o1/home", "/org/o1/wikis"])
      expect(asks(address)).toEqual([true, false]);
  });

  test("an address that isn't an id asks for nothing of it", () => {
    expect(asked("/org/o1/c/..%2F..%2Fadmin").urls).toHaveLength(4);
    expect(asked("/org/o1%20x/home").urls).toEqual(ACCOUNT);
  });

  test("the parts are the server's, each for the route the server answers it with", () => {
    const source = readFileSync(join(import.meta.dir, "../../server/src/routes/app/boot.ts"), "utf8");
    const served = new Map(
      [...source.matchAll(/^ {2}(\w+): "(\/[^"]+)",$/gm)].map(([, name = "", path = ""]) => [name, path]),
    );
    const named = [...partsOf(asked("/org/o1/c/c1").urls), "wikiPages"];
    expect(named.length).toBeGreaterThan(38);
    expect(new Set(named).size).toBe(named.length);
    expect(named.sort()).toEqual(Object.keys(PART_PATHS).sort());
    for (const name of named) {
      const own = PART_PATHS[name]
        ?.replace("{org}", "")
        .replaceAll("{channel}", "{channelId}")
        .replace("?personal=1", "")
        .replace("?people=0", "");
      expect({ name, path: own }).toEqual({ name, path: served.get(name) });
    }
  });
});

describe("each read of the first screen takes its part", () => {
  /** What the app calls for each part. A part the app would ask at another address would be read for nothing. */
  const calls = (api: ReturnType<typeof createApiClient>): Record<string, () => Promise<unknown>> => ({
    channels: () => api.chat.channels("o1"),
    dms: () => api.dms.list("o1"),
    agents: () => api.agents.list("o1"),
    formerAgents: () => api.agents.former("o1"),
    members: () => api.orgs.members("o1"),
    roles: () => api.roles.list("o1"),
    agentStatus: () => api.agents.statuses("o1"),
    working: async () => api.working?.list("o1"),
    approvals: () => api.approvals.list("o1"),
    notificationCount: () => api.notifications.count("o1"),
    unreadThreads: async () => api.reads?.unreadThreads("o1"),
    machineOutages: () => api.machines.outages("o1"),
    sidebarView: () => api.orgs.sidebarView("o1"),
    agentGroups: () => api.agentGroups.list("o1"),
    aiStatus: () => api.agents.aiStatus("o1"),
    archivedChannels: () => api.chat.archived("o1"),
    callsAvailable: () => api.calls.available("o1"),
    computerSetup: () => api.machines.computerSetup("o1"),
    invitations: () => api.orgs.allInvitations("o1"),
    machines: () => api.machines.list("o1"),
    overview: () => api.orgs.overview("o1"),
    people: () => api.orgs.people("o1"),
    settings: () => api.orgs.settings("o1"),
    sidebarItems: () => api.orgs.sidebarItems("o1"),
    sidebarOrder: () => api.orgs.sidebarOrder("o1"),
    sidebarTools: () => api.orgs.sidebarToolOrder("o1"),
    unreadTasks: async () => api.reads?.unreadTasks?.("o1"),
    waiting: () => api.notifications.waiting("o1"),
    waitingNotifications: () => api.notifications.list("o1", { filter: "waiting", limit: 50 } as never),
    wikiTitles: () => api.wiki.titles("o1"),
    messages: () => api.chat.messages("o1", "c1", { limit: 100, onCards: () => {} }),
    threadLines: () => api.threads.inChannel("o1", "c1", { tab: "all", limit: 100 }),
    archivedThreadLines: () => api.threads.inChannel("o1", "c1", { tab: "archived", limit: 100 }),
    channelMembers: () => api.chat.members("o1", "c1"),
    channelFiles: () => api.artifacts.page("o1", { channelId: "c1", limit: 5, counts: false }),
    consultations: () => api.agents.consultations("o1", "c1"),
    followUps: () => api.chat.followUps("o1", "c1"),
    pins: async () => api.pins?.list("o1", "c1"),
    talkAsks: () => api.notifications.talkAsks("o1", "c1"),
    models: () => api.agents.models(),
    webPush: () => api.push.webKey(),
    speechKey: () => api.system.speechKey(),
    // Last: asked only where the wiki opens.
    wikiPages: () => api.wiki.tree("o1"),
  });

  test("the client asks for each at the very address its part answers", async () => {
    const { api, sent } = client();
    const all = calls(api);
    expect(Object.keys(all).sort()).toEqual(Object.keys(PART_PATHS).sort());
    asked("/org/o1/c/c1");
    for (const [name, call] of Object.entries(all)) {
      if (name === "wikiPages") {
        earlyReads.drop();
        asked("/org/o1/wiki");
      }
      // Its own reading of an empty body may fail: only what goes out counts here.
      await Promise.resolve()
        .then(call)
        .catch(() => {});
      // Taken, so its address is the part's own; and nothing else went out.
      const own = PART_PATHS[name]?.replace("{org}", ORG).replaceAll("{channel}", "c1") ?? "";
      const left = earlyReads.take(own.startsWith(ORG) ? own : `/api/app${own}`) !== undefined;
      expect({ name, left, sent }).toEqual({ name, left: false, sent: [] });
    }
  });

  test("the app's start and its routes' loaders ask for nothing again, with lists kept from before or without", async () => {
    for (const kept of [false, true]) {
      asked("/org/o1/c/c1");
      const { api, sent } = client();
      const qc = new QueryClient();
      if (kept) {
        qc.setQueryData(keys.channels("o1"), [{ id: "c1", isMember: true }]);
        await qc.invalidateQueries({ queryKey: keys.channels("o1") });
      }
      void api.account.authConfig();
      void api.account.me();
      void api.system.instance();
      prefetchShell(qc, api, "o1");
      prefetchChannel(qc, api, "o1", "c1");
      await soon();
      expect({ kept, sent }).toEqual({ kept, sent: [] });
      earlyReads.drop();
    }
  });

  test("once: the next read of the same address goes out", async () => {
    asked("/org/o1/c/c1", { answer: server({ people: { status: 200, body: { people: [{ id: "ana" }] } } }) });
    const { api, sent } = client(() => Response.json({ people: [] }));
    expect(await api.orgs.people("o1")).toEqual([{ id: "ana" }] as never);
    expect(sent).toEqual([]);
    expect(await api.orgs.people("o1")).toEqual([]);
    expect(sent).toEqual([`GET ${ORG}/people`]);
  });

  test("the shell's first read is seeded with the parts, personal agents and all", async () => {
    asked("/org/o1/c/c1", {
      answer: server({
        channels: { status: 200, body: { channels: [{ id: "c1" }] } },
        agents: { status: 200, body: { agents: [{ id: "mine" }] } },
      }),
    });
    const { api, sent } = client();
    const qc = new QueryClient();
    prefetchShell(qc, api, "o1");
    await soon();
    expect(qc.getQueryData(keys.channels("o1"))).toEqual([{ id: "c1" }]);
    expect(qc.getQueryData(keys.agents("o1"))).toEqual([{ id: "mine" }]);
    expect(sent).toEqual([]);
  });
});

describe("what a boot can't answer", () => {
  test("an older server that refuses so many parts, or doesn't know them: each read goes out by its own route", async () => {
    const olds = [
      () => Response.json({ error: { code: "bad_request" } }, { status: 400 }),
      server(Object.fromEntries(Object.keys(PART_PATHS).map((name) => [name, undefined]))),
      () => Response.json({}),
    ];
    for (const answer of olds) {
      asked("/org/o1/c/c1", { answer });
      const { api, sent } = client();
      await api.chat.messages("o1", "c1", { limit: 100, onCards: () => {} }).catch(() => {});
      await api.agents.aiStatus("o1").catch(() => {});
      await api.orgs.boot?.("o1").catch(() => {});
      expect(sent).toEqual([
        `GET ${ORG}/channels/c1/messages?limit=100&include=cards`,
        `GET ${ORG}/ai-status`,
        `GET ${ORG}/boot?personal=1&people=0`,
      ]);
      earlyReads.drop();
    }
  });

  test("a refusal is the route's own answer; a part that broke is asked again", async () => {
    asked("/org/o1/c/c1", {
      answer: server({
        invitations: { status: 403, body: { error: { code: "forbidden", message: "No" } } },
        people: { status: 500, body: { error: { code: "internal_error" } } },
        webPush: { status: 404, body: { error: { code: "not_found" } } },
      }),
    });
    const { api, sent } = client(() => Response.json({ people: [{ id: "ana" }] }));
    const refused = await api.orgs.allInvitations("o1").catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ApiError);
    expect(refused).toMatchObject({ status: 403, code: "forbidden", message: "No" });
    expect(await api.push.webKey()).toBeNull();
    expect(sent).toEqual([]);
    expect(await api.orgs.people("o1")).toEqual([{ id: "ana" }] as never);
    expect(sent).toEqual([`GET ${ORG}/people`]);
  });

  test("out of the workspace, or its session over: the app hears it from its own reads, as ever", async () => {
    for (const status of [404, 401]) {
      asked("/org/o1/c/c1", { answer: () => Response.json({ error: { code: "no" } }, { status }) });
      const { api, sent } = client(() => Response.json({ error: { code: "no" } }, { status }));
      expect(await api.chat.channels("o1").catch((e: ApiError) => e.status)).toBe(status);
      expect(sent).toEqual([`GET ${ORG}/channels?people=0`]);
      earlyReads.drop();
    }
  });

  test("one that never reached the server", async () => {
    window.__agentesEarly = new Map([
      [`${ORG}/boot?personal=1&people=0&parts=people`, Promise.reject(new TypeError("lost"))],
    ]);
    const { api, sent } = client(() => Response.json({ people: [] }));
    expect(await api.orgs.people("o1")).toEqual([]);
    expect(sent).toEqual([`GET ${ORG}/people`]);
  });
});

describe("a live connection that came back", () => {
  /** The page's own `fetch`, answered as the server would. */
  const back = (channelIds: string[], parts: Parameters<typeof server>[0] = {}) => {
    const real = globalThis.fetch;
    const urls: string[] = [];
    globalThis.fetch = ((url: string) => {
      urls.push(url);
      return Promise.resolve(server(parts)(url));
    }) as typeof fetch;
    try {
      earlyReads.ask("o1", channelIds);
    } finally {
      globalThis.fetch = real;
    }
    return urls;
  };

  test("asks once for the open conversations and once for the workspace, however long the page has been open", async () => {
    performance.now = () => 3_600_000;
    const urls = back(["c1"], { people: { status: 200, body: { people: [{ id: "ana" }] } } });
    expect(urls.map((url) => url.split("&parts=")[0])).toEqual([
      `${ORG}/boot?channelId=c1`,
      `${ORG}/boot?personal=1&people=0`,
    ]);
    // What it opened with, but for the person's own, which no gap changes.
    expect(partsOf(urls).sort()).toEqual(
      Object.keys(PART_PATHS)
        // Nor the wiki's whole list, which its own screens alone read.
        .filter((name) => !["models", "webPush", "speechKey", "wikiPages"].includes(name))
        .sort(),
    );
    const { api, sent } = client();
    expect(await api.orgs.people("o1")).toEqual([{ id: "ana" }] as never);
    await api.chat.messages("o1", "c1", { limit: 100, onCards: () => {} }).catch(() => {});
    await api.orgs.boot?.("o1");
    expect(sent).toEqual([]);
    performance.now = () => 3_600_000 + EARLY_MAX_MS + 1;
    await api.orgs.overview("o1").catch(() => {});
    expect(sent).toEqual([`GET ${ORG}/overview`]);
  });

  test("no conversation on screen: the workspace alone; two of them: one read each", () => {
    expect(back([])).toHaveLength(1);
    expect(back(["c1", "c2"])).toHaveLength(3);
  });
});

describe("an answer is only for the screen that opens now", () => {
  const taken = () => earlyReads.take(`${ORG}/people`) !== undefined;

  test("not one from long ago", () => {
    asked("/org/o1/c/c1");
    performance.now = () => EARLY_MAX_MS + 1;
    expect(taken()).toBe(false);
  });

  test("nor one from before something was written", async () => {
    asked("/org/o1/c/c1");
    const { api, sent } = client();
    await api.orgs.setSidebarItem("o1", "drive" as never, "more" as never).catch(() => {});
    await api.orgs.sidebarOrder("o1").catch(() => {});
    expect(sent.at(-1)).toBe(`GET ${ORG}/me/sidebar/order`);
  });

  test("signed out, the refusals don't wait for whoever signs in next on this page", async () => {
    const kept = async (me: Promise<unknown>) => {
      asked("/org/o1/c/c1");
      dropEarlyUnlessSignedIn(me);
      await me.catch(() => {});
      await Promise.resolve();
      const left = taken();
      earlyReads.drop();
      return left;
    };
    expect(await kept(Promise.resolve(null))).toBe(false);
    expect(await kept(Promise.reject(new Error("no answer")))).toBe(false);
    expect(await kept(Promise.resolve({ user: { id: "ana" } }))).toBe(true);
  });

  test("signed out by hand, what nobody took doesn't wait for whoever signs in next on this page", () => {
    // Everything goes with them, or the page stays as it is with nobody signed in (an invitation's).
    const leaves = [(qc: QueryClient) => qc.clear(), (qc: QueryClient) => void qc.setQueryData(keys.me, null)];
    for (const leave of leaves) {
      const qc = new QueryClient();
      const stop = dropEarlyOnSignOut(qc);
      asked("/org/o1/c/c1");
      qc.setQueryData(keys.me, { user: { id: "ana" } });
      expect(earlyReads.take(`${ORG}/crew`) ?? earlyReads.take("/api/app/me")).toBeDefined();
      leave(qc);
      expect(taken()).toBe(false);
      stop();
    }
  });
});
