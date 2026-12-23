import { useQueryClient } from "@tanstack/react-query";
import { Outlet, useRouterState } from "@tanstack/react-router";
import { Activity, type ComponentType, lazy, memo, Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { aheadPane } from "@/lib/ahead";
import { rowStamp } from "@/lib/prefetch";
import { VisitContext } from "@/lib/visit";
import type { ChannelPage as ChannelPageFn } from "@/pages/ChannelPage";
import type { DmPage as DmPageFn } from "@/pages/DmPage";

/** Number of recently visited conversations kept warm inside React `<Activity mode="hidden">` panes. */
const POOL_MAX = 6;

type ChannelProps = Parameters<typeof ChannelPageFn>[0];
type DmProps = Parameters<typeof DmPageFn>[0];

let channelPromise: Promise<{ default: ComponentType<ChannelProps> }> | null = null;
const loadChannel = () => {
  channelPromise ??= import("@/pages/ChannelPage").then((m) => ({ default: m.ChannelPage }));
  return channelPromise;
};
const LazyChannelPage = lazy(loadChannel);

let dmPromise: Promise<{ default: ComponentType<DmProps> }> | null = null;
const loadDm = () => {
  dmPromise ??= import("@/pages/DmPage").then((m) => ({ default: m.DmPage }));
  return dmPromise;
};
const LazyDmPage = lazy(loadDm);

/** Preloads the conversation page chunks ahead of a press so cold first clicks don't wait on module fetch. */
export function preloadConversationChunk(kind: "channel" | "dm") {
  if (kind === "channel") void loadChannel().catch(() => undefined);
  else void loadDm().catch(() => undefined);
}

function ConversationLoadingShell() {
  return (
    <main className="shell__main shell__main--chat" aria-busy="true">
      <header className="channel__header" />
    </main>
  );
}

/** After the page in its pane, so drawn when all of it has been: no effect says so of a page out of sight. */
function Drawn({ born }: { born: number }) {
  "use no memo";
  aheadPane.drawn(born);
  return null;
}

/**
 * One kept conversation. `visit` changes each time it comes on screen: it draws then, with what came while it was away,
 * in the commit that shows it. Going away, or another one coming and going, draws it no more: every switch drew the one
 * left behind and each one kept, all unseen.
 */
const PooledConversation = memo(function PooledConversation({
  kind,
  id,
  visit,
  born,
}: {
  kind: PoolEntry["kind"];
  id: string;
  visit: number;
  born: number | undefined;
}) {
  // Not compiled: the compiler keeps the page's element while `kind` and `id` hold, and a new visit would draw nothing.
  "use no memo";
  return (
    <VisitContext.Provider value={visit}>
      <Suspense fallback={<ConversationLoadingShell />}>
        {kind === "channel" ? (
          <LazyChannelPage channelId={id} />
        ) : (
          <LazyDmPage target={kind === "dm-agent" ? { agentId: id } : { userId: id }} />
        )}
        {born !== undefined && visit === 0 && <Drawn born={born} />}
      </Suspense>
    </VisitContext.Provider>
  );
});

interface PoolEntry {
  key: string;
  kind: "channel" | "dm-agent" | "dm-person";
  id: string;
  /** The drawing made ahead of its opening that it opened with (`AheadPane`); none: drawn as it opened. */
  born?: number;
}

const KEY_OF = { channel: "c", "dm-agent": "dm-agent", "dm-person": "dm-person" } as const;

interface RouteMatch {
  entry: PoolEntry | null;
  evictKey: string | null;
}

function selectConversationKey(
  orgId: string,
  leaf: { routeId?: string; params?: unknown; search?: unknown } | undefined,
): string {
  if (!leaf) return "";
  const params = (leaf.params ?? {}) as Record<string, unknown>;
  if (params.orgId !== orgId) return "";
  const search = (leaf.search ?? {}) as Record<string, unknown>;
  const hasJump =
    (typeof search.m === "string" && search.m.length > 0) ||
    (typeof search.adjust === "string" && search.adjust.length > 0);
  const prefix = hasJump ? "evict:" : "";

  if (leaf.routeId === "/org/$orgId/c/$channelId" && typeof params.channelId === "string" && params.channelId) {
    return `${prefix}c:${params.channelId}`;
  }
  if (leaf.routeId === "/org/$orgId/dm/agent/$agentId" && typeof params.agentId === "string" && params.agentId) {
    return `${prefix}dm-agent:${params.agentId}`;
  }
  if (leaf.routeId === "/org/$orgId/dm/person/$userId" && typeof params.userId === "string" && params.userId) {
    return `${prefix}dm-person:${params.userId}`;
  }
  return "";
}

function parseConversationKey(routeKey: string): RouteMatch {
  if (!routeKey) return { entry: null, evictKey: null };
  if (routeKey.startsWith("evict:")) return { entry: null, evictKey: routeKey.slice("evict:".length) };
  if (routeKey.startsWith("c:")) {
    return { entry: { key: routeKey, kind: "channel", id: routeKey.slice("c:".length) }, evictKey: null };
  }
  if (routeKey.startsWith("dm-agent:")) {
    return { entry: { key: routeKey, kind: "dm-agent", id: routeKey.slice("dm-agent:".length) }, evictKey: null };
  }
  if (routeKey.startsWith("dm-person:")) {
    return { entry: { key: routeKey, kind: "dm-person", id: routeKey.slice("dm-person:".length) }, evictKey: null };
  }
  return { entry: null, evictKey: null };
}

/**
 * Keeps the last `POOL_MAX` visited conversations mounted inside React 19 `<Activity mode="visible" | "hidden">`.
 * The one a press is about to open is drawn there too, ahead of it (`aheadPane`): hidden, it runs no effect, so nothing
 * in it is said to be here, seen or read, and nothing is joined, until it shows.
 * Switching back to a recent conversation flips `mode="visible"` in a single frame — zero DOM teardown/rebuild,
 * zero Markdown re-parsing, zero GC pause — while inactive conversations have their effects paused and zero layout cost.
 */
export function ConversationOutlet({ orgId }: { orgId: string }) {
  // Follow the exact committed leaf match in `s.matches` (the exact array `<Outlet />` renders), returning a
  // primitive string so `useRouterState`'s referential equality never triggers extra renders or store loops.
  const routeKey = useRouterState({
    select: (s) => selectConversationKey(orgId, s.matches[s.matches.length - 1]),
  });
  const { entry: active, evictKey } = parseConversationKey(routeKey);

  const [poolState, setPoolState] = useState<{
    orgId: string;
    entries: PoolEntry[];
    order: string[];
    /** The one on screen, and how many times each one came on it (`PooledConversation`'s `visit`). */
    shown: string | null;
    visits: ReadonlyMap<string, number>;
  }>({ orgId, entries: [], order: [], shown: null, visits: new Map() });

  const qc = useQueryClient();
  const ahead = useSyncExternalStore(aheadPane.subscribe, aheadPane.get);
  const aheadKey = ahead?.orgId === orgId ? `${KEY_OF[ahead.kind]}:${ahead.id}` : null;

  // Synchronize pool during render so the active conversation renders on the very first commit frame.
  let entries = poolState.orgId === orgId ? poolState.entries : [];
  let order = poolState.orgId === orgId ? poolState.order : [];
  let changed = poolState.orgId !== orgId;

  if (evictKey && entries.some((e) => e.key === evictKey)) {
    entries = entries.filter((e) => e.key !== evictKey);
    order = order.filter((k) => k !== evictKey);
    changed = true;
  }

  if (active) {
    const exists = entries.some((e) => e.key === active.key);
    const alreadyNewest = order[order.length - 1] === active.key;
    if (!exists || !alreadyNewest) {
      const nextOrder = [...order.filter((k) => k !== active.key), active.key];
      // Drawn ahead, and nothing new there since: it only has to show.
      const drawn = ahead && aheadKey === active.key && ahead.stamp === rowStamp(qc, ahead) ? ahead.born : undefined;
      let nextEntries = exists ? entries : [...entries, { ...active, born: drawn }];
      // Preserve DOM order of kept entries (never reorder siblings in JSX, which resets WebKit scrollTop)
      // and evict only the least recently used entry when exceeding `POOL_MAX`.
      while (nextOrder.length > POOL_MAX) {
        const oldest = nextOrder.shift();
        if (oldest) nextEntries = nextEntries.filter((e) => e.key !== oldest);
      }
      entries = nextEntries;
      order = nextOrder;
      changed = true;
    }
  }

  const shown = active?.key ?? null;
  let { visits } = poolState;
  if (shown !== poolState.shown) {
    if (shown) visits = new Map(visits).set(shown, (visits.get(shown) ?? 0) + 1);
    changed = true;
  }

  if (changed) {
    setPoolState({ orgId, entries, order, shown, visits });
  }

  const pooled = aheadKey !== null && entries.some((e) => e.key === aheadKey);
  useEffect(() => {
    if (pooled) aheadPane.drop();
  }, [pooled]);
  const panes: PoolEntry[] =
    ahead && aheadKey !== null && !pooled
      ? [...entries, { key: aheadKey, kind: ahead.kind, id: ahead.id, born: ahead.born }]
      : entries;

  // Always in the order they were first opened: bringing the one on screen to the front moved the others in the page,
  // and the browser took each moved conversation apart and styled it again, on every switch. The hidden ones are out
  // of the accessibility tree and of the tab order wherever they stand. Whoever looks one up in the whole document
  // asks for the one on screen (`checkVisibility`).
  return (
    <>
      {active === null && <Outlet />}
      {panes.map((item) => {
        const mode = active?.key === item.key ? "visible" : "hidden";
        return (
          <Activity key={`${orgId}:${item.key}:${item.born ?? ""}`} mode={mode}>
            <PooledConversation kind={item.kind} id={item.id} visit={visits.get(item.key) ?? 0} born={item.born} />
          </Activity>
        );
      })}
    </>
  );
}
