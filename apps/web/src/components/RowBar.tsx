import { Button } from "@agenteschat/ui";
import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";

/** Off, every row has its bar as it draws: for a test about what a bar does, not about when it comes. */
export const rowBars = { onDemand: true };

/** What builds the bar of each row that hasn't one yet, told what reached it. */
const waiting = new WeakMap<Element, (e: Event) => void>();
let listening: Document | null = null;

/** The pointer over a row, a finger on it or the focus in it: its bar comes, at once. One listener for every row. */
function reached(e: Event) {
  const from = e.target instanceof Element ? e.target : null;
  for (let row = from?.closest(".ac-msg"); row; row = row.parentElement?.closest(".ac-msg")) waiting.get(row)?.(e);
}
function listen() {
  if (listening === document) return;
  listening = document;
  for (const type of ["pointerover", "pointerdown", "focusin"])
    document.addEventListener(type, reached, { capture: true, passive: true });
}

/** What a row asks of its tools without holding them. */
export interface RowReach<Tools> {
  /** A pointer or the focus is in the row. */
  reached: () => void;
  /** The tools, built now if nobody had reached the row: from an event, never while drawing. */
  tools: () => Tools | null;
  /** The tools if they are built. */
  built: () => Tools | null;
}

/**
 * A message's bar of actions (`children`, a `.ac-msg__actions`), built when the pointer, a finger or the focus first
 * reaches its row, and kept from then on: nobody sees it before, and every row of a conversation carried its two dozen
 * elements and its closed menus.
 *
 * Until then the same toolbar holds one button in its place, unseen as the bar is. Tab finds it where the bar's buttons
 * will be, and it hands the focus to the first of them, or to the last when the keys come from after it, so the bar is
 * one Tab away as ever. A screen reader finds the toolbar by its name, and pressing the button builds the rest.
 */
export function RowBar<Tools>({
  label,
  early = false,
  handle,
  children,
}: {
  /** The bar's name; none for a row with no bar, whose tools (its right click's menu) still wait to be asked for. */
  label: string | null;
  /** Built as the row draws. */
  early?: boolean;
  handle: RefObject<RowReach<Tools> | null>;
  /** The bar and whatever else acts on the message, handing its tools over; `reached`: by a pointer, a finger or the focus. */
  children: (tools: RefObject<Tools | null>, reached: boolean) => ReactNode;
}) {
  const { t } = useTranslation();
  const [reach, setReach] = useState<"none" | "built" | "reached">(rowBars.onDemand ? "none" : "built");
  const built = early || reach !== "none";
  // A message on its way has no bar: once sent it gets one, and only then is there a row to wait for the pointer on.
  const barred = label !== null;
  const tools = useRef<Tools | null>(null);
  const stand = useRef<HTMLDivElement>(null);
  const row = useRef<Element | null>(null);
  /** Which end of the bar takes the focus the button in its place had. */
  const enter = useRef<"first" | "last" | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `barred` is why it runs again
  useLayoutEffect(() => {
    const reached = () => setReach("reached");
    handle.current = {
      reached,
      tools: () => {
        if (!tools.current) flushSync(reached);
        return tools.current;
      },
      built: () => tools.current,
    };
    const gone = () => {
      handle.current = null;
    };
    if (built) {
      const bar = row.current?.querySelectorAll<HTMLElement>(".ac-msg__actions button:not(:disabled)");
      if (enter.current && bar?.length) bar[enter.current === "first" ? 0 : bar.length - 1]?.focus();
      enter.current = null;
      return gone;
    }
    const at = stand.current?.closest(".ac-msg");
    if (!at) return gone;
    listen();
    row.current = at;
    waiting.set(at, (e) => {
      // Read here and not in the button's own `onFocus`: a browser runs what this listener left to do before it calls
      // the next one, so the bar has taken the button's place by the time React would hear of its focus.
      const button = stand.current;
      if (e.type === "focusin" && button && e.target instanceof Node && button.contains(e.target)) {
        const from = (e as FocusEvent).relatedTarget;
        const after = from instanceof Node && button.compareDocumentPosition(from) & Node.DOCUMENT_POSITION_FOLLOWING;
        enter.current = after ? "last" : "first";
      }
      reached();
    });
    // Already under the pointer: it came while the message was on its way, and says nothing more until it moves on.
    if (at.matches(":hover")) reached();
    return () => {
      gone();
      waiting.delete(at);
    };
  }, [built, handle, barred]);
  if (built) return children(tools, reach === "reached");
  if (label === null) return null;
  return (
    <div ref={stand} className="ac-msg__actions" role="toolbar" aria-label={label}>
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        aria-label={t("channel.more")}
        onClick={() => {
          enter.current ??= "first";
          setReach("reached");
        }}
      />
    </div>
  );
}
