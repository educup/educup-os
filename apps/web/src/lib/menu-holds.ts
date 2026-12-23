/** What stands open over the list from something in it (a message's ⋯, its emoji picker): it moves with its row. */
const OPEN = '[aria-haspopup][aria-expanded="true"]';

const waiting = new WeakMap<Element, () => void>();

/**
 * Whether the list stays where it is because a menu of one of its rows is open: following a new message would slide the
 * menu under the pointer, and the press would land on another item. `then` runs once it closes, the last one asked for.
 */
export function menuHolds(list: Element, then: () => void): boolean {
  if (!list.querySelector(OPEN)) return false;
  const watched = waiting.has(list);
  waiting.set(list, then);
  if (watched) return true;
  const closing = new MutationObserver(() => {
    if (list.isConnected && list.querySelector(OPEN)) return;
    closing.disconnect();
    const follow = waiting.get(list);
    waiting.delete(list);
    if (list.isConnected) follow?.();
  });
  // Its row going away closes it too.
  closing.observe(list, { subtree: true, childList: true, attributeFilter: ["aria-expanded"] });
  return true;
}
