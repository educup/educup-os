/**
 * What a press is about to open, asked for before it (`useAheadOfPress`): between the pointer resting on a conversation's
 * link and the click there are 100 to 300 ms, about as long as its messages take. The server doesn't pay for the rows
 * the pointer only crosses: a short rest first, one conversation at a time, and the one waiting its turn is let go of
 * as the pointer leaves its row. One already on its way is kept: the server has answered it by the time it would hear.
 */

/**
 * How long the pointer stands still on a link first. On its way to another row it never does: it tells of a move every 8
 * to 16 ms. No longer than that takes to know, since the page comes that much later.
 */
export const REST_MS = 30;
/** The keys rest longer: the focus and the command menu's lit row move on with each key. */
export const KEYS_REST_MS = 150;

export interface Ahead<P> {
  /** The pointer (or the keys) came to `place`. Again on the same one, nothing. */
  rest(place: P, ms?: number): void;
  /** The pointer is still travelling: the rest starts over, until it has been one. */
  stir(): void;
  /** It left. */
  leave(): void;
  /** It is being pressed: at once, whatever else is on its way. */
  press(place: P): void;
}

/**
 * `read` asks for a place's page and says when it is in, or answers null when there is nothing to ask. `ready` is told
 * once it is there, if the pointer still rests on it: pressed, there is no time left to do more with it.
 */
export function createAhead<P>({
  keyOf,
  read,
  ready,
}: {
  keyOf: (place: P) => string;
  read: (place: P, pressed: boolean) => Promise<unknown> | null;
  ready: (place: P) => void;
}): Ahead<P> {
  let on: { key: string; pressed?: true; timer?: ReturnType<typeof setTimeout>; waits?: () => void } | null = null;
  let reading: string | null = null;
  let next: P | null = null;

  const came = (place: P) => {
    if (on?.key === keyOf(place) && !on.pressed) ready(place);
  };
  const go = (place: P) => {
    const key = keyOf(place);
    if (reading === key) return;
    if (reading !== null) {
      next = place;
      return;
    }
    const work = read(place, false);
    if (!work) return came(place);
    reading = key;
    const done = () => {
      reading = null;
      came(place);
      const waited = next;
      next = null;
      if (waited) go(waited);
    };
    void work.then(done, done);
  };
  const leave = () => {
    clearTimeout(on?.timer);
    next = null;
    on = null;
  };
  return {
    rest(place, ms = REST_MS) {
      const key = keyOf(place);
      if (on?.key === key) return;
      leave();
      const here: NonNullable<typeof on> = { key };
      on = here;
      here.waits = () => {
        clearTimeout(here.timer);
        here.timer = setTimeout(() => {
          here.waits = undefined;
          go(place);
        }, ms);
      };
      here.waits();
    },
    stir: () => on?.waits?.(),
    leave,
    press(place) {
      leave();
      const key = keyOf(place);
      on = { key, pressed: true };
      // Unless it is on its way from the rest.
      if (reading !== key) void read(place, true)?.catch(() => {});
    },
  };
}

/**
 * A read asked ahead: never awaited, and its failure is nobody's news. `meta.ahead` keeps the end of a session from
 * sending someone to the sign-in for passing over a link (`query-client.ts`), and `quiet` the progress bar from showing;
 * the page, once open, takes the read as its own and says how it went.
 */
export const ahead = <Q extends object>(query: Q) => ({ ...query, meta: { ahead: true, quiet: true } });

/** Whether this link asks for thrift: nothing is read ahead on it. */
export function thriftyLink(): boolean {
  if (typeof navigator === "undefined") return false;
  const { connection } = navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } };
  return connection?.saveData === true || ["slow-2g", "2g", "3g"].includes(connection?.effectiveType ?? "");
}

/** A conversation as the workspace's addresses name it. */
export interface ConversationPlace {
  orgId: string;
  kind: "channel" | "dm-agent" | "dm-person";
  id: string;
  /** Its address also names what opens in it (a message, a thread): its page isn't drawn ahead. */
  within?: boolean;
}

const KINDS = { c: "channel", "dm/agent": "dm-agent", "dm/person": "dm-person" } as const;

/** The conversation an address of the app opens, or null. */
export function conversationAt(href: string, base: string): ConversationPlace | null {
  let url: URL;
  try {
    url = new URL(href, base);
  } catch {
    return null;
  }
  if (url.origin !== new URL(base).origin) return null;
  const [, orgId, kind, id] = /^\/org\/([^/]+)\/(c|dm\/agent|dm\/person)\/([^/]+)\/?$/.exec(url.pathname) ?? [];
  if (!orgId || !kind || !id) return null;
  const place = { orgId, kind: KINDS[kind as keyof typeof KINDS], id: decodeURIComponent(id) };
  return url.search || url.hash ? { ...place, within: true } : place;
}

/** A conversation's page drawn before its opening, out of sight (`ConversationPool`). */
export interface AheadPane {
  orgId: string;
  kind: ConversationPlace["kind"];
  id: string;
  /** What its list row said as it was drawn (`rowStamp`): with other news since, it is drawn anew. */
  stamp: string;
  /** Tells this drawing from any other of the same conversation. */
  born: number;
}

/** One left unopened goes after this: what it shows of now (times, who is here) would be old. */
export const AHEAD_KEPT_MS = 30_000;

let pane: AheadPane | null = null;
/** The drawing that was drawn to its end (`born`). */
let whole = 0;
let births = 0;
let expiry: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const put = (next: AheadPane | null) => {
  if (pane === next) return;
  pane = next;
  for (const listener of [...listeners]) listener();
};

/** The one page drawn ahead, at most. */
export const aheadPane = {
  get: () => pane,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  draw(place: ConversationPlace, stamp: string) {
    const { orgId, kind, id } = place;
    if (pane?.orgId === orgId && pane.kind === kind && pane.id === id && pane.stamp === stamp) return;
    births += 1;
    put({ orgId, kind, id, stamp, born: births });
    clearTimeout(expiry);
    expiry = setTimeout(() => put(null), AHEAD_KEPT_MS);
  },
  drop() {
    clearTimeout(expiry);
    put(null);
  },
  /** Told from the end of its drawing. */
  drawn(born: number) {
    whole = born;
  },
  /** Its press came first: unfinished, it would only be in the way of the page drawn as it opens. */
  settle() {
    if (pane && pane.born !== whole) this.drop();
  },
};
