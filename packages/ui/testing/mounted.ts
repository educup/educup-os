/** What React keeps for an element: enough of it to walk. */
interface Fiber {
  tag: number;
  // biome-ignore lint/suspicious/noExplicitAny: a component's type in each of its wrappers
  type: any;
  child: Fiber | null;
  sibling: Fiber | null;
}

/** Functions, classes, forwarded refs and memoized functions, by React's own numbers. */
const COMPONENTS = new Set([0, 1, 11, 15]);

/** The names of the components mounted under `el`, one per component: what it costs to draw, whatever it shows. */
export function mounted(el: Element): string[] {
  const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$") || k.startsWith("__reactContainer$"));
  const names: string[] = [];
  const walk = (first: Fiber | null) => {
    for (let fiber = first; fiber; fiber = fiber.sibling) {
      if (COMPONENTS.has(fiber.tag)) {
        const type = fiber.type?.render ?? fiber.type?.type ?? fiber.type;
        names.push(fiber.type?.displayName || type?.displayName || type?.name || "(no name)");
      }
      walk(fiber.child);
    }
  };
  if (key) {
    // The container's own fiber is a draw behind the one on screen.
    const own = (el as unknown as Record<string, Fiber & { stateNode?: { current?: Fiber } }>)[key];
    walk(own?.stateNode?.current?.child ?? own?.child ?? null);
  }
  return names;
}
