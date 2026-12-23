/**
 * What stands right before each thing in a conversation's list, as `data-after` on it: over-pages.css spaces the list by
 * it. Said by a rule instead (`+`), Firefox restyles every row after one that comes or goes, for good once a rule asked;
 * and no component can say it, since a row puts one thing in the list, or none, or several (the line of who it asked,
 * the message, the work it handed over).
 */

/** A message, a line that isn't one, or what pushes a short list down; null: nothing the gap depends on. */
export type After = "message" | "line" | "spacer" | null;

export function afterOf(el: Element): After {
  const before = el.previousElementSibling?.classList;
  if (!before || before.contains("ac-divider") || before.contains("channel__unread")) return null;
  if (before.contains("ac-msg")) return "message";
  return before.contains("channel__spacer") ? "spacer" : "line";
}

function say(el: Element) {
  const after = afterOf(el);
  if (el.getAttribute("data-after") === after) return;
  if (after) el.setAttribute("data-after", after);
  else el.removeAttribute("data-after");
}

const watched = new WeakMap<Element, MutationObserver>();

/** Only what has something else before it now is looked at: what came, and what follows what came or went. */
function follow(list: Element, records: readonly MutationRecord[]) {
  const moved = new Set<Node | null>();
  for (const { addedNodes, nextSibling } of records) {
    moved.add(nextSibling);
    for (const node of addedNodes) if (node instanceof Element) moved.add(node).add(node.nextElementSibling);
  }
  for (const node of moved) if (node instanceof Element && node.parentElement === list) say(node);
}

/** Keeps `data-after` true on everything in `list`, always before it is drawn. Answers how to stop. */
export function watchGaps(list: HTMLElement | null) {
  if (!list) return;
  for (const el of list.children) say(el);
  const seen = new MutationObserver((records) => follow(list, records));
  seen.observe(list, { childList: true });
  watched.set(list, seen);
  return () => {
    seen.disconnect();
    watched.delete(list);
  };
}

/** The same at once, for whoever measures the list in the pass that changed it: the observer only hears after. */
export function settleGaps(list: Element | null) {
  const seen = list && watched.get(list);
  if (seen) follow(list, seen.takeRecords());
}
