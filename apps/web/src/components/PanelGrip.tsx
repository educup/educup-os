import { cx, lookOnce, ResizeHandle } from "@agenteschat/ui";
import { useLayoutEffect, useRef, useState } from "react";
import { useOrg } from "@/components/org-context";
import { STORAGE_KEYS, storage } from "@/lib/storage";
import "./live/talk-grip.css";

/** What a grip sizes: the panel it measures, the length on the work area it sets, and that length's bounds. */
export interface GripDock {
  /** `y`: its height, by its top edge. Left out, its width, by its left edge. */
  axis?: "x" | "y";
  /** The custom property on the work area that holds the panel's width. */
  prop: string;
  /** Where the person's width is kept (`.<user id>.<org id>` after it). */
  key: string;
  /** The panel, a child of the work area. */
  panel: string;
  min: number;
  max: (work: HTMLElement) => number;
  /** The width when the person never dragged it; null leaves it to the stylesheet. */
  fallback: (work: HTMLElement) => number | null;
}

/** A width within what `dock` allows in `work` now. */
export const clampTo = (dock: GripDock, work: HTMLElement, width: number) =>
  Math.round(Math.min(dock.max(work), Math.max(dock.min, width)));

/** The right column of a conversation (a DM's details, a channel's members): its narrowest and widest. */
export const SIDE_COLUMN_MIN = 260;
export const SIDE_COLUMN_MAX = 480;
/** The room the conversation keeps beside the column, however wide it is dragged. */
const SIDE_COLUMN_CHAT = 420;

/**
 * The right column of a conversation, a DM's details (`AgentSidebar`) or a channel's members (`MembersColumn`): one
 * width for both, so moving between a channel and a DM never moves the column. Set on the work's sheet
 * (`.shell__pages`), whose column reads it (`SideSheet`, side-column.css, members.css).
 */
export const SIDE_COLUMN_DOCK: GripDock = {
  prop: "--side-col-w",
  key: STORAGE_KEYS.sideColumnWidth,
  panel: ":scope > .members-side:not([data-leaving])",
  min: SIDE_COLUMN_MIN,
  max: (work) => Math.max(SIDE_COLUMN_MIN, Math.min(SIDE_COLUMN_MAX, work.clientWidth - SIDE_COLUMN_CHAT)),
  fallback: () => null,
};

/**
 * The handle on a docked panel's left edge, or its top one (`dock.axis` "y") (ADR 0199), the kit's `ResizeHandle`:
 * dragged, the panel takes that size and what is beside it follows as it moves; the arrows change it a step, Home and
 * End go to its least and its most, a double click or a double tap gives back the default. The size is the person's,
 * kept per person and workspace, and set on `work` as `dock.prop`. `label` names it for a screen reader, `hint` is its
 * tip. `className` places it.
 */
export function PanelGrip({
  work,
  dock,
  label,
  hint,
  className,
}: {
  work: HTMLElement;
  dock: GripDock;
  label: string;
  hint: string;
  className?: string;
}) {
  const { org, me } = useOrg();
  const key = `${dock.key}.${me.user.id}.${org.id}`;
  const [saved, setSaved] = useState<number | null>(() => readWidth(storage.get(key)));
  const [shown, setShown] = useState<number | null>(() => lastOf(work, dock, saved)?.shown ?? null);
  // The widest `dock` allows now, read again as the window resizes, during a drag too: the handle clamps to it, and
  // the panel's own width may not change when the window does. Known before the handle is first seen (the effect below).
  const [widest, setWidest] = useState(() => lastOf(work, dock, saved)?.widest ?? dock.min);
  // A drag or a key is drawing the width: the window's resize leaves it be until it ends.
  const moving = useRef(false);

  // The person's width while docked (within what the window allows now, again as it resizes); the default after.
  // Before the first paint, so the panel never shows at another width first.
  useLayoutEffect(() => {
    const allowed = () => (saved === null ? dock.fallback(work) : clampTo(dock, work, saved));
    const settle = (max: number, width: number | null) => {
      showWidth(work, dock, width);
      const now = panelWidth(work, dock);
      setWidest(max);
      setShown(now);
      keepLast(work, dock, { saved, widest: max, width, shown: now });
    };
    const apply = () => {
      const max = dock.max(work);
      if (moving.current) setWidest(max);
      else settle(max, allowed());
    };
    // The width the last grip here had (another conversation's, or this one before it was hidden), else the person's
    // own: right unless the window is too narrow for it, which is read once, with the frame's own layout, before it is
    // drawn. Asked for here, each conversation opened laid the whole page out for it.
    const last = lastOf(work, dock, saved);
    const first = last ? last.width : saved && Math.max(dock.min, saved);
    showWidth(work, dock, first);
    if (last) {
      setWidest(last.widest);
      setShown(last.shown);
    }
    const stop = lookOnce(work, () => {
      const max = dock.max(work);
      const width = allowed();
      const known = width === first && last?.widest === max && last.shown === panelWidth(work, dock);
      return known ? undefined : () => settle(max, width);
    });
    if (!stop) apply();
    window.addEventListener("resize", apply);
    return () => {
      stop?.();
      window.removeEventListener("resize", apply);
      leaveWidth(work, dock);
    };
  }, [saved, work, dock]);

  const save = (width: number | null) => {
    if (width === null) storage.remove(key);
    else storage.set(key, String(width));
    setSaved(width);
  };
  // The handle is the panel's left edge: the panel is after it, so leftwards widens it.
  return (
    <ResizeHandle
      axis={dock.axis ?? "x"}
      grows="after"
      variant="edge"
      className={dock.axis === "y" ? className : cx("lf-talk-grip", className)}
      value={shown ?? dock.min}
      min={dock.min}
      max={widest}
      measure={() => panelWidth(work, dock)}
      onResize={(width) => {
        moving.current = true;
        showWidth(work, dock, width);
      }}
      onCommit={save}
      onEnd={() => {
        moving.current = false;
      }}
      onReset={() => save(null)}
      label={label}
      title={hint}
    />
  );
}

/** The docked panel's width (its height, for one sized by its top edge) on screen now. */
const panelWidth = (work: HTMLElement, dock: GripDock) => {
  const box = work.querySelector<HTMLElement>(dock.panel)?.getBoundingClientRect();
  return Math.round((dock.axis === "y" ? box?.height : box?.width) ?? dock.min);
};

interface Applied {
  /** The person's width it was worked out from. */
  saved: number | null;
  widest: number;
  /** What it set, null when the stylesheet's. */
  width: number | null;
  /** The panel's own width then. */
  shown: number;
}

/** What each work area's grip worked out last: the next conversation's has the same area, panel and person. */
const applied = new WeakMap<HTMLElement, Map<GripDock, Applied>>();

const lastOf = (work: HTMLElement, dock: GripDock, saved: number | null) => {
  const last = applied.get(work)?.get(dock);
  return last?.saved === saved ? last : undefined;
};

function keepLast(work: HTMLElement, dock: GripDock, now: Applied) {
  const docks = applied.get(work) ?? new Map<GripDock, Applied>();
  applied.set(work, docks.set(dock, now));
}

/** Widths whose grip has gone, still on their work area until the page has settled on what comes after (`leaveWidth`). */
const leaving = new WeakMap<HTMLElement, Set<string>>();

/** Sets the panel's width on the work area (its width and the room kept for it). */
function showWidth(work: HTMLElement, dock: GripDock, width: number | null) {
  leaving.get(work)?.delete(dock.prop);
  const value = width === null ? "" : `${width}px`;
  if (work.style.getPropertyValue(dock.prop) === value) return;
  if (width === null) work.style.removeProperty(dock.prop);
  else work.style.setProperty(dock.prop, value);
}

/**
 * Takes the panel's width off the work area, unless another grip sets it in this same change: from one conversation to
 * the next, the width taken away and put back laid out the whole page twice. Still before anything is drawn.
 */
function leaveWidth(work: HTMLElement, dock: GripDock) {
  const props = leaving.get(work) ?? new Set<string>();
  leaving.set(work, props);
  props.add(dock.prop);
  queueMicrotask(() => {
    if (props.has(dock.prop)) showWidth(work, dock, null);
  });
}

/** A stored width, or null for none (or one that isn't a width). */
function readWidth(value: string | null): number | null {
  const width = value === null ? Number.NaN : Number(value);
  return Number.isFinite(width) && width > 0 ? Math.round(width) : null;
}
