import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { createApiClient, keys } from "@agenteschat/client";
import { QueryClient } from "@tanstack/react-query";
import { dropEarlyUnlessSignedIn, EARLY_MAX_MS, takeEarly } from "@/lib/early-reads";
import { prefetchChannel, prefetchShell } from "@/lib/prefetch";

const INDEX = readFileSync(join(import.meta.dir, "../index.html"), "utf8");

/** What index.html asks for at this address, before any of the app's code. */
function asked(address: string, over: { unknownHost?: boolean } = {}) {
  const { pathname, search, href } = new URL(address, "https://app.example.com");
  const doc = new DOMParser().parseFromString(INDEX, "text/html");
  if (over.unknownHost) doc.documentElement.setAttribute("data-unknown-host", "");
  const win: { __agentesEarly?: Map<string, Promise<Response>> } = {};
  const calls: { url: string; init: RequestInit }[] = [];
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
      return Promise.resolve(Response.json({}));
    },
  };
  for (const script of doc.querySelectorAll("script:not([src])"))
    new Function(...Object.keys(globals), script.textContent ?? "")(...Object.values(globals));
  return { calls, urls: calls.map((c) => c.url), answers: win.__agentesEarly };
}

// The page has just opened, however long this run of tests has been going: an answer is good for `EARLY_MAX_MS`.
const clock = performance.now;
beforeEach(() => {
  performance.now = () => 100;
});
afterEach(() => {
  performance.now = clock;
  delete window.__agentesEarly;
});

const SHELL = ["boot", "agent-groups", "me/sidebar"].map((p) => `/api/app/organizations/o1/${p}`);
const ACCOUNT = ["/api/app/auth-config", "/api/app/me", "/api/instance"];

describe("what the address names is asked in the first HTML", () => {
  test("a channel's: exactly what the app reads as it opens there, which then asks for none of it again", async () => {
    const { answers, urls } = asked("/org/o1/c/c1");
    window.__agentesEarly = answers;
    const sent: string[] = [];
    const api = createApiClient({
      early: takeEarly,
      fetch: async (url) => {
        sent.push(String(url));
        return Response.json({});
      },
    });
    // The app's own start (main.tsx), then the routes' loaders.
    void api.account.authConfig();
    void api.account.me();
    void api.system.instance();
    const qc = new QueryClient();
    prefetchShell(qc, api, "o1");
    prefetchChannel(qc, api, "o1", "c1");
    await new Promise((done) => setTimeout(done, 10));
    expect(urls.length).toBe(14);
    // Every answer was taken: one the app has no use for would be a read for nothing.
    expect([...(answers?.keys() ?? [])]).toEqual([]);
    expect(sent.filter((url) => urls.includes(url))).toEqual([]);
    expect(sent).toEqual([]);
  });

  test("with the lists kept from before, the channel list still waits for the read that brings it", async () => {
    const { answers } = asked("/org/o1/c/c1");
    window.__agentesEarly = answers;
    const sent: string[] = [];
    const api = createApiClient({
      early: takeEarly,
      fetch: async (url) => {
        sent.push(String(url));
        return Response.json({});
      },
    });
    const qc = new QueryClient();
    qc.setQueryData(keys.channels("o1"), [{ id: "c1", isMember: true }]);
    await qc.invalidateQueries({ queryKey: keys.channels("o1") });
    prefetchShell(qc, api, "o1");
    prefetchChannel(qc, api, "o1", "c1");
    await new Promise((done) => setTimeout(done, 10));
    expect(sent).toEqual([]);
  });

  test("another page of a workspace: the account and the shell; outside one, the account", () => {
    expect(asked("/org/o1/home").urls).toEqual([...ACCOUNT, ...SHELL]);
    expect(asked("/org/o1/dm/agent/a1").urls).toEqual([...ACCOUNT, ...SHELL]);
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

  test("an address that isn't an id asks for nothing of it", () => {
    expect(asked("/org/o1/c/..%2F..%2Fadmin").urls).toEqual([...ACCOUNT, ...SHELL]);
    expect(asked("/org/o1%20x/home").urls).toEqual(ACCOUNT);
  });
});

describe("the app takes each answer once", () => {
  test("then the address is asked as ever", () => {
    const answer = Promise.resolve(Response.json({}));
    window.__agentesEarly = new Map([["/api/app/me", answer]]);
    expect(takeEarly("/api/instance")).toBeUndefined();
    expect(takeEarly("/api/app/me")).toBe(answer);
    expect(takeEarly("/api/app/me")).toBeUndefined();
  });

  test("not one from long ago", () => {
    const put = () => {
      window.__agentesEarly = new Map([["/api/app/me", Promise.resolve(Response.json({}))]]);
    };
    put();
    performance.now = () => EARLY_MAX_MS + 1;
    expect(takeEarly("/api/app/me")).toBeUndefined();
  });

  test("signed out, the refusals don't wait for whoever signs in next on this page", async () => {
    const boot = "/api/app/organizations/o1/boot";
    const kept = async (me: Promise<unknown>) => {
      window.__agentesEarly = new Map([[boot, Promise.resolve(new Response("{}", { status: 401 }))]]);
      dropEarlyUnlessSignedIn(me);
      await me.catch(() => {});
      await Promise.resolve();
      return takeEarly(boot) !== undefined;
    };
    expect(await kept(Promise.resolve(null))).toBe(false);
    expect(await kept(Promise.reject(new Error("no answer")))).toBe(false);
    expect(await kept(Promise.resolve({ user: { id: "ana" } }))).toBe(true);
  });
});
