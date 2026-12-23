import type { EditorView } from "prosemirror-view";
import { ySyncPluginKey } from "y-prosemirror";

/** How long an answer holds with nothing of this person's in between (ms): what else may move the text shows by then. */
const HOLDS_MS = 500;

/** The part of y-prosemirror's binding that asks (1.3): its own, not in its types. */
interface Asks {
  _isDomSelectionInView?: () => boolean;
}

/**
 * Whether this person's caret is on screen. The binding asks at each of someone else's changes, to keep it there if it
 * was: measured then, in the middle of the change, the whole document was laid out once more for every letter another
 * person wrote. What was measured as the last frame was drawn is still so until this person scrolls, resizes or moves
 * the caret, and a change of theirs that scrolls to the caret leaves it on screen.
 */
export function caretSight(view: EditorView) {
  const binding = (ySyncPluginKey.getState(view.state) as { binding?: Asks } | undefined)?.binding;
  const measure = binding?._isDomSelectionInView?.bind(binding);
  let known: { inSight: boolean; at: number } | null = null;
  const know = (inSight: boolean) => {
    known = { inSight, at: performance.now() };
    return inSight;
  };
  const forget = () => {
    known = null;
  };
  if (binding && measure) {
    binding._isDomSelectionInView = () =>
      known && performance.now() - known.at < HOLDS_MS ? known.inSight : know(measure());
  }
  window.addEventListener("scroll", forget, true);
  window.addEventListener("resize", forget);
  return {
    /** This person changed the text or moved the caret: `scrolled` when the change took the caret on screen itself. */
    mine(scrolled: boolean) {
      if (scrolled) know(true);
      else forget();
    },
    /** Asks now, where the layout is due anyway: as a frame is drawn. */
    look() {
      if (measure && view.hasFocus()) know(measure());
    },
    destroy() {
      window.removeEventListener("scroll", forget, true);
      window.removeEventListener("resize", forget);
    },
  };
}
