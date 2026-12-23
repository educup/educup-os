/** What React keeps of a component on screen, as far as counting its draws needs it. */
interface Fiber {
  tag: number;
  flags: number;
  type: unknown;
  child: Fiber | null;
  sibling: Fiber | null;
  alternate: Fiber | null;
  stateNode: unknown;
}
/** Function, forwardRef, memo and simple memo components. */
const COMPONENTS = new Set([0, 11, 14, 15]);
/** The component ran in this commit (`PerformedWork`). */
const DREW = 1;

const nameOf = (type: unknown): string => {
  const t = type as { name?: string; displayName?: string; type?: unknown; render?: unknown } | null;
  return t?.displayName || t?.name || (t?.type || t?.render ? nameOf(t.type ?? t.render) : "");
};

/**
 * Counts how many times each component draws from now on, by name, in the app rendered in `container` (what
 * `renderApp` and `renderPage` answer): each commit puts a new tree in its root's `current`, and the components that
 * ran for it are marked there. `of` is all the components of that name together, `forget` starts over.
 */
export function countDraws(container: Element) {
  const key = Object.keys(container).find((k) => k.startsWith("__reactContainer$"));
  const host = key ? (container as unknown as Record<string, Fiber>)[key] : undefined;
  if (!host) throw new Error("nothing is rendered in this container");
  const root = host.stateNode as { current: Fiber };
  const counts = new Map<string, number>();
  const visit = (from: Fiber | null) => {
    for (let f = from; f; f = f.sibling) {
      if (COMPONENTS.has(f.tag) && (f.flags & DREW) !== 0) {
        const name = nameOf(f.type);
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
      // The same children as before: nothing under it was looked at in this commit.
      if (f.child && (!f.alternate || f.child !== f.alternate.child)) visit(f.child);
    }
  };
  let { current } = root;
  Object.defineProperty(root, "current", {
    configurable: true,
    get: () => current,
    set: (next: Fiber) => {
      current = next;
      visit(next.child);
    },
  });
  return { of: (name: string) => counts.get(name) ?? 0, forget: () => counts.clear() };
}
