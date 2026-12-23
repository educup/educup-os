/**
 * What a modal menu, list or dialog takes from the page under it, without telling every element of the page. Radix
 * blocks the page with `pointer-events: none` on <body>, which every element inherits: the whole page's styles are
 * worked out again as each one opens, and again as it closes. Here the page (`root`) has a value of its own
 * (`data-presses`, layers.css), so nothing in it changes, and while <body> is blocked one empty layer of the page's own
 * takes the presses (`held`): over its layers and under whatever opens after it in <body>.
 *
 * A control that sets `pointer-events: auto` itself answers while <body> is blocked (the bar of the message whose menu
 * is open, a canvas's tools), so under the pointer that layer still lets it through (`through`). The page's own value,
 * `visiblePainted`, is `auto` under another name: that is how the two are told apart.
 */
export function shieldPresses(root: HTMLElement): () => void {
  const page = root.ownerDocument;
  const say = (presses: "free" | "held" | "through") => {
    if (root.dataset.presses !== presses) root.dataset.presses = presses;
  };
  const answers = (el: Element | undefined) =>
    el !== undefined && el !== root && root.contains(el) && getComputedStyle(el).pointerEvents === "auto";
  const follow = (e: PointerEvent) => {
    // The layer is `root`'s `::after`: what it takes says `root`, and what is under it comes next.
    if (e.target === root) {
      const [, under] = page.elementsFromPoint(e.clientX, e.clientY);
      if (answers(under)) say("through");
    } else if (root.dataset.presses === "through" && !answers(e.target as Element)) say("held");
  };
  let blocked = false;
  const update = () => {
    const now = page.body.style.pointerEvents === "none";
    if (now === blocked) return;
    blocked = now;
    if (blocked) {
      say(answers([...root.querySelectorAll(":hover")].at(-1)) ? "through" : "held");
      page.addEventListener("pointermove", follow, true);
    } else {
      say("free");
      page.removeEventListener("pointermove", follow, true);
    }
  };
  say("free");
  // Right after the script that blocked or freed <body>, before any press.
  const watch = new MutationObserver(update);
  watch.observe(page.body, { attributes: true, attributeFilter: ["style"] });
  update();
  return () => {
    watch.disconnect();
    page.removeEventListener("pointermove", follow, true);
    delete root.dataset.presses;
  };
}
