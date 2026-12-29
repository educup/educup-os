import { defaultLayout } from "@agenteschat/client/lib/support-types";
import { ResizeHandle } from "@agenteschat/ui";
import { useLayoutEffect, useRef, useState } from "react";
import { useLabels } from "./common";

const panes = [".sd-nav", ".sd-inbox", ".sd-side"] as const;
const names = ["inboxes", "queue", "details"] as const;
type Column = 0 | 1 | 2;

/** Measure the rendered panes, including the limits imposed by the current
 * window. A saved preference can be much wider than the panel on screen. */
function bounds(pane: HTMLElement, desk: HTMLElement) {
  const style = getComputedStyle(pane);
  let free = desk.clientWidth;
  for (const other of desk.children) {
    if (other === pane || !other.getClientRects().length) continue;
    free -= Number.parseFloat(getComputedStyle(other).minWidth) || 0;
  }
  const min = Number.parseFloat(style.minWidth) || 0;
  const max = Math.max(min, Math.min(Number.parseFloat(style.maxWidth) || 540, free));
  return { min, max, value: pane.offsetWidth };
}

export function PanelGrip({
  index,
  columns,
  change,
}: {
  index: Column;
  columns: number[];
  change: (widths: number[]) => void;
}) {
  const { l } = useLabels();
  const ref = useRef<HTMLDivElement>(null);
  const fallback = defaultLayout.columns[index] ?? 300;
  const saved = columns[index] ?? fallback;
  const [sizes, setSizes] = useState({ min: 160, max: 540, value: saved });
  useLayoutEffect(() => {
    const pane = ref.current?.parentElement;
    const desk = pane?.parentElement;
    if (!pane || !desk) return;
    const update = () => {
      if (desk.querySelector(".sd-handle[data-active]")) return;
      if (!pane.offsetWidth) {
        setSizes((old) => (old.value === saved ? old : { ...old, value: saved }));
        return;
      }
      const next = bounds(pane, desk);
      setSizes((old) => (old.min === next.min && old.max === next.max && old.value === next.value ? old : next));
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    // A sibling can appear or collapse without changing this pane's width.
    const observe = () => {
      observer.disconnect();
      observer.observe(desk);
      for (const child of desk.children) observer.observe(child);
    };
    observe();
    const children = new MutationObserver(observe);
    children.observe(desk, { childList: true });
    return () => {
      observer.disconnect();
      children.disconnect();
    };
  }, [saved]);
  const panel = () => ref.current?.parentElement;
  // The kit coalesces moves into animation frames. Draw on this pane alone:
  // neither React nor a preference request belongs in the pointer loop.
  const preview = (size: number) => {
    const pane = panel();
    if (pane) pane.style.flex = `0 0 ${size}px`;
  };
  const finish = () => panel()?.style.removeProperty("flex");
  const commit = (size: number) => {
    const desk = panel()?.parentElement;
    const next = columns.slice();
    // At the minimum thread width flexbox may have shrunk a neighbour.
    // Keep that split on release without resetting any hidden pane.
    for (const [i, selector] of panes.entries()) {
      const neighbour = desk?.querySelector<HTMLElement>(selector);
      if (i === index || !neighbour?.offsetWidth) continue;
      // Full-width table and compact inspector widths aren't user choices.
      if (getComputedStyle(neighbour).flexGrow === "0") next[i] = neighbour.offsetWidth;
    }
    next[index] = size;
    change(next);
  };
  return (
    <ResizeHandle
      ref={ref}
      axis="x"
      variant="edge"
      className="sd-handle"
      label={l("resize") + " · " + l(names[index])}
      grows={index === 2 ? "after" : "before"}
      {...sizes}
      measure={() => panel()?.offsetWidth || sizes.value}
      onResize={preview}
      onCommit={commit}
      onEnd={finish}
      onReset={() => {
        const reset = Math.min(sizes.max, Math.max(sizes.min, fallback));
        preview(reset);
        commit(reset);
        finish();
      }}
    />
  );
}
