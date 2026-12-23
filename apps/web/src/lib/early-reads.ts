import { BOOT_QUERY, PART_PATHS, partStands, type ReadAnswer } from "@agenteschat/client";

/**
 * What the page's address names, asked by index.html before any of the app has loaded: the person and the server, each
 * by its own route, and the first screen in one or two reads that hold many (`GET …/boot`, ADR 0330). Each answer is
 * handed to the first read of its own address (`createApiClient`'s `early`), which would otherwise go out only once the
 * app's code has run, its route has loaded and the session's read is back.
 *
 * A part of a boot is the answer of the route it stands for, so the query that asks that route makes of it exactly what
 * it makes of its own read. What a boot can't answer (an older server without the part, or one that refuses to be asked
 * for so many; a part that broke) comes to no answer, and the read goes out by its own route.
 *
 * index.html keeps the lists; `test/early-reads.test.ts` holds them to what the app reads as it opens.
 */
declare global {
  interface Window {
    __agentesEarly?: Map<string, Promise<Response>>;
  }
}

/** An answer nobody took this long after it was asked for (the page's own: after its navigation) is too old by then. */
export const EARLY_MAX_MS = 10_000;
/** Until when the answers on their way are good, on the page's clock. */
let until = EARLY_MAX_MS;

type Parts = Partial<Record<string, ReadAnswer>>;
/** Each address with an answer on its way, and that answer. Null until the first read asks. */
let answers: Map<string, () => Promise<Response | ReadAnswer | undefined>> | null = null;

function spread(asked: Map<string, Promise<Response>>) {
  const out: NonNullable<typeof answers> = new Map();
  for (const [url, answer] of asked) {
    const { pathname, searchParams } = new URL(url, window.location.origin);
    const names = searchParams.get("parts")?.split(",");
    if (!names) {
      out.set(url, () => answer);
      continue;
    }
    // The whole read refused (no session, not in the workspace, an older server): no part of it is an answer.
    let read: Promise<Parts> | undefined;
    const parts = () => {
      read ??= answer.then(async (res) => (res.ok ? (((await res.json()) as { parts?: Parts }).parts ?? {}) : {}));
      return read;
    };
    const org = pathname.slice(0, -"/boot".length);
    const channel = searchParams.get("channelId") ?? "";
    for (const name of names) {
      const path = PART_PATHS[name];
      if (!path) continue;
      const own = path.replace("{org}", org).replace("{channel}", channel);
      out.set(path.startsWith("{org}") ? own : `/api/app${own}`, async () => partStands((await parts())[name]));
    }
    // The shell's own first read (`readBoot`) asks for the lists it seeds without naming them: they are all here.
    if (names.includes("channels"))
      out.set(`${pathname}?${BOOT_QUERY}`, async () => {
        const all = await parts();
        return all.channels ? { status: 200, body: { parts: all } } : undefined;
      });
  }
  return out;
}

/** The answers on their way, for `createApiClient`: each one once, then its address is asked as ever. */
export const earlyReads = {
  take(url: string) {
    if (!answers) {
      if (!window.__agentesEarly) return undefined;
      answers = spread(window.__agentesEarly);
    }
    const answer = answers.get(url);
    if (!answer) return undefined;
    answers.delete(url);
    return performance.now() < until ? answer() : undefined;
  },
  /** Lets go of them all. */
  drop() {
    answers = null;
    delete window.__agentesEarly;
    until = EARLY_MAX_MS;
  },
  /**
   * The same two reads again, for a workspace open already whose live connection came back: every list on screen is
   * about to be read, over forty requests one by one. Call it right before they are.
   */
  ask(orgId: string, channelIds: readonly string[]) {
    const boot = `/api/app/organizations/${encodeURIComponent(orgId)}/boot`;
    const asked = new Map<string, Promise<Response>>();
    const ask = (query: string, parts: readonly string[]) => {
      const url = `${boot}?${query}&parts=${parts}`;
      const answer = fetch(url, { credentials: "same-origin", headers: { accept: "application/json" } });
      answer.catch(() => {});
      asked.set(url, answer);
    };
    for (const id of channelIds) ask(`channelId=${encodeURIComponent(id)}`, CHANNEL_PARTS);
    ask(BOOT_QUERY, ORG_PARTS);
    answers = spread(asked);
    until = performance.now() + EARLY_MAX_MS;
  },
};

const partsAt = (is: (path: string) => boolean) => Object.keys(PART_PATHS).filter((name) => is(PART_PATHS[name] ?? ""));
const CHANNEL_PARTS = partsAt((path) => path.includes("{channel}"));
/** The person's own (`models`, `speechKey`) don't change while the line is down. */
const ORG_PARTS = partsAt(
  // The wiki's whole list is its own screens' alone: every other one has its titles.
  (path) => path.startsWith("{org}") && !path.includes("{channel}") && path !== PART_PATHS.wikiPages,
);

/**
 * Nobody signed in, or no answer: the rest were refused too, and whoever signs in next, on this same page, must read
 * their own and never one of those refusals, which would send them back to the sign-in.
 */
export function dropEarlyUnlessSignedIn(me: Promise<unknown>) {
  void me.then((person) => {
    if (!person) earlyReads.drop();
  }, earlyReads.drop);
}
