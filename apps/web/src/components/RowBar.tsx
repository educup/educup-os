import { Button } from "@agenteschat/ui";
import { type FocusEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

/** Off, every row has its bar as it draws: for a test about what a bar does, not about when it comes. */
export const rowBars = { onDemand: true };

/** What builds the bar of each row that hasn't one yet. */
const waiting = new WeakMap<Element, () => void>();
let listening: Document | null = null;

/** The pointer over a row, a finger on it or the focus in it: its bar comes, at once. One listener for every row. */
function reached(e: Event) {
  const from = e.target instanceof Element ? e.target : null;
  for (let row = from?.closest(".ac-msg"); row; row = row.parentElement?.closest(".ac-msg")) waiting.get(row)?.();
}
function listen() {
  if (listening === document) return;
  listening = document;
  for (const type of ["pointerover", "pointerdown", "focusin"])
    document.addEventListener(type, reached, { capture: true, passive: true });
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
export function RowBar({ label, children }: { label: string; children: ReactNode }) {
  const { t } = useTranslation();
  const [built, setBuilt] = useState(!rowBars.onDemand);
  const stand = useRef<HTMLDivElement>(null);
  const row = useRef<Element | null>(null);
  /** Which end of the bar takes the focus the button in its place had. */
  const enter = useRef<"first" | "last" | null>(null);
  useLayoutEffect(() => {
    if (built) {
      const bar = row.current?.querySelectorAll<HTMLElement>(".ac-msg__actions button:not(:disabled)");
      if (enter.current && bar?.length) bar[enter.current === "first" ? 0 : bar.length - 1]?.focus();
      enter.current = null;
      return;
    }
    const at = stand.current?.closest(".ac-msg");
    if (!at) return;
    listen();
    row.current = at;
    waiting.set(at, () => setBuilt(true));
    return () => {
      waiting.delete(at);
    };
  }, [built]);
  if (built) return children;
  const take = (e: FocusEvent<HTMLElement>) => {
    const from = e.relatedTarget;
    const after =
      from instanceof Node && e.currentTarget.compareDocumentPosition(from) & Node.DOCUMENT_POSITION_FOLLOWING;
    enter.current = after ? "last" : "first";
  };
  return (
    <div ref={stand} className="ac-msg__actions" role="toolbar" aria-label={label}>
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        aria-label={t("channel.more")}
        onFocus={take}
        onClick={() => {
          enter.current ??= "first";
          setBuilt(true);
        }}
      />
    </div>
  );
}
