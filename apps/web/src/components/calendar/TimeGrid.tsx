import {
  addMinutes,
  type CalItem,
  canEditEvent,
  dayItemsKey,
  dragRange,
  grownHeights,
  HOUR_PX,
  hourLabel,
  initialScrollMinutes,
  keptHeights,
  layoutBars,
  layoutDay,
  minutesOfDay,
  type Placed,
  SNAP_MIN,
  sameDay,
  shiftDays,
  shortDay,
  uses12h,
  yToMinutes,
} from "@agenteschat/client/lib/calendar";
import { dateFormat, toYmd } from "@agenteschat/client/lib/format";
import { Button, Icon, Popover, Skeleton } from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import {
  type CSSProperties,
  memo,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useActors } from "@/components/actors";
import { useOrg } from "@/components/org-context";
import { useRowAction } from "@/hooks/useRowAction";
import { EventChip } from "./EventChip";

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const NO_HEIGHTS: ReadonlyMap<string, number> = new Map();
/** Movement before a press on a chip becomes a drag (px). */
const DRAG_SLOP = 4;

/** A task is due on a date. Its title shouldn't make every other day start lower. */
function Deadlines({ day, items }: { day: Date; items: CalItem[] }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const actors = useActors();
  const label = [t("calendar.filter.deadline"), shortDay(i18n.language, day), items.length].join(" · ");
  return (
    <Popover
      label={label}
      side="bottom"
      className="cal-more"
      trigger={
        <Button variant="bare" className="cal-week__due tabular" aria-label={label} title={label}>
          <Icon name="issues" size={14} />
          <span>{items.length}</span>
        </Button>
      }
    >
      <p className="cal-more__title">{shortDay(i18n.language, day)}</p>
      <div className="cal-more__list">
        {items.map((item) => (
          <Link
            key={item.key}
            to="/org/$orgId/issues/$number"
            params={{ orgId: org.id, number: String(item.issueNumber) }}
            className="cal-due-link ac-iconline"
          >
            {item.owner ? actors.avatar(item.owner) : <Icon name="issues" size={16} />}
            <span>{t("calendar.deadline", { number: item.issueNumber, title: item.title })}</span>
          </Link>
        ))}
      </div>
    </Popover>
  );
}

interface Gesture {
  kind: "create" | "move" | "resize";
  dayIndex: number;
  /** Pointer start (client px). */
  x0: number;
  y0: number;
  /** Create: y in the column. */
  colY0: number;
  colY1: number;
  item?: CalItem;
  dMin: number;
  dDay: number;
  moved: boolean;
}

/** A day's measured heights (px, by key), and what the day held when they were measured (`dayItemsKey`). */
interface DayMeasure {
  held: string;
  heights: ReadonlyMap<string, number>;
}

/**
 * The day/week grid: hours 00:00–24:00 in a scroll area (opens around 07:00
 * or the first event), all-day and multi-day items as bars on top,
 * reminders as one-line rows at their time, overlapping items side by side, today's column tinted with a filled day
 * pill, and the current-time line. Drag on empty space to create; drag a
 * chip to move it, its bottom edge to resize.
 */
export function TimeGrid({
  days,
  items,
  today,
  now,
  loading,
  focusDay,
  openKey,
  onOpenKey,
  details,
  onCreate,
  onMove,
  onFocusDay,
  emptyHint,
}: {
  days: Date[];
  items: CalItem[];
  today: Date;
  now: Date;
  loading: boolean;
  focusDay: Date;
  openKey: string | null;
  onOpenKey: (key: string | null) => void;
  details: (item: CalItem) => ReactNode;
  onCreate: (range: { start: Date; end: Date }) => void;
  onMove: (item: CalItem, range: { start: Date; end: Date }) => void;
  onFocusDay: (d: Date) => void;
  emptyHint: string | null;
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const scroller = useRef<HTMLDivElement>(null);
  const [gesture, setGesture] = useState<Gesture | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  gestureRef.current = gesture;
  const suppressClick = useRef(false);
  // Worked out once for what the grid holds, not at each move of a drag.
  const deadlines = useMemo(() => items.filter((item) => item.kind === "deadline"), [items]);
  const bars = useMemo(
    () =>
      layoutBars(
        items.filter((item) => item.kind !== "deadline"),
        days,
      ),
    [items, days],
  );
  const lanes = Math.max(0, ...bars.map((b) => b.lane + 1));
  const cols = days.length;

  // Opens scrolled to ~07:00 or a little before the first event (once per set of days).
  const daysKey = days.map(toYmd).join(",");
  const scrolledFor = useRef("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll once per set of days, when items first arrive
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || loading || scrolledFor.current === daysKey) return;
    scrolledFor.current = daysKey;
    // 8 above the hour's line: its label stands half over the line, so the first one in sight shows whole.
    el.scrollTop = (initialScrollMinutes(items, days) / 60) * HOUR_PX - 8;
  }, [daysKey, loading]);

  // How tall each block and reminder is drawn: a name that wraps reaches past its slot, and what starts under it
  // then goes beside it, never under it (`layoutDay`). For one set of days at one width they only grow
  // (`grownHeights`), so the layout settles; other days or another width measure again from nothing, and on a day
  // whose items changed (`dayItemsKey`), so does whatever met the change (`keptHeights`), drawn first without its
  // height. The grid's own width, not the scroll area's: a scrollbar that comes and goes with what is drawn must not
  // start it over.
  const [measured, setMeasured] = useState<{ at: string; days: readonly DayMeasure[] }>(() => ({ at: "", days: [] }));
  const held = useMemo(() => days.map((d) => dayItemsKey(items, d)), [items, days]);
  const laid = useMemo(
    () =>
      days.map((d, i) => {
        const day = measured.at.startsWith(`${daysKey}@`) ? measured.days[i] : undefined;
        return layoutDay(items, d, day ? keptHeights(day.heights, day.held, held[i] as string) : NO_HEIGHTS);
      }),
    [items, days, daysKey, held, measured],
  );
  useLayoutEffect(() => {
    const at = `${daysKey}@${scroller.current?.parentElement?.clientWidth ?? 0}`;
    const cols = scroller.current?.querySelectorAll<HTMLElement>(".cal-week__col");
    const next = held.map((h, i): DayMeasure => {
      const drawn = new Map<string, number>();
      for (const el of cols?.[i]?.querySelectorAll<HTMLElement>("[data-measure]") ?? [])
        if (el.offsetHeight > 0) drawn.set(el.dataset.measure ?? "", el.offsetHeight);
      const was = measured.at === at ? measured.days[i] : undefined;
      const heights = grownHeights(was ? keptHeights(was.heights, was.held, h) : NO_HEIGHTS, drawn);
      return was?.held === h && was.heights === heights ? was : { held: h, heights };
    });
    if (measured.at !== at || next.some((day, i) => day !== measured.days[i])) setMeasured({ at, days: next });
  });

  const colAt = (clientX: number, clientY: number) => {
    const hit = typeof document.elementFromPoint === "function" ? document.elementFromPoint(clientX, clientY) : null;
    const col = hit?.closest<HTMLElement>("[data-col-index]");
    return col ? Number(col.dataset.colIndex) : null;
  };

  // Pointer moves and the release, wherever the pointer goes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: listen while a gesture lasts; the latest state is in a ref
  useEffect(() => {
    if (!gesture) return;
    const move = (e: PointerEvent) => {
      const g = gestureRef.current;
      if (!g) return;
      const dx = e.clientX - g.x0;
      const dy = e.clientY - g.y0;
      const moved = g.moved || Math.abs(dx) > DRAG_SLOP || Math.abs(dy) > DRAG_SLOP;
      if (g.kind === "create") {
        setGesture({ ...g, colY1: g.colY0 + dy, moved });
        return;
      }
      const dMin = Math.round(((dy / HOUR_PX) * 60) / SNAP_MIN) * SNAP_MIN;
      const over = g.kind === "move" ? colAt(e.clientX, e.clientY) : null;
      setGesture({ ...g, dMin, dDay: over === null ? g.dDay : over - g.dayIndex, moved });
    };
    const up = () => {
      const g = gestureRef.current;
      setGesture(null);
      if (!g) return;
      const day = days[g.dayIndex];
      if (!day) return;
      if (g.kind === "create") {
        onCreate(dragRange(day, g.colY0, g.moved ? g.colY1 : g.colY0));
        return;
      }
      if (!g.moved || !g.item) return;
      suppressClick.current = true;
      const it = g.item;
      if (g.kind === "move") {
        const start = addMinutes(shiftDays(it.start, g.dDay), g.dMin);
        onMove(it, { start, end: new Date(start.getTime() + (it.end.getTime() - it.start.getTime())) });
      } else {
        const end = addMinutes(it.end, g.dMin);
        onMove(it, { start: it.start, end: end > it.start ? end : addMinutes(it.start, SNAP_MIN) });
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [gesture !== null]);

  const startCreate = (e: ReactPointerEvent<HTMLDivElement>, dayIndex: number) => {
    if (e.button !== 0 || e.target !== e.currentTarget) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const y = e.clientY - rect.top;
    setGesture({
      kind: "create",
      dayIndex,
      x0: e.clientX,
      y0: e.clientY,
      colY0: y,
      colY1: y,
      dMin: 0,
      dDay: 0,
      moved: false,
    });
  };
  const startMove = useCallback(
    (e: ReactPointerEvent<HTMLElement>, item: CalItem, dayIndex: number, kind: "move" | "resize") => {
      if (e.button !== 0 || item.kind !== "event") return;
      e.stopPropagation();
      setGesture({
        kind,
        dayIndex,
        x0: e.clientX,
        y0: e.clientY,
        colY0: 0,
        colY1: 0,
        item,
        dMin: 0,
        dDay: 0,
        moved: false,
      });
    },
    [],
  );
  /** A block's click after its own drag is the drag's end, never an opening (`dragged`: it is one that moves). */
  const onOpen = useRowAction((item: CalItem, open: boolean, dragged: boolean) => {
    if (dragged && suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    onOpenKey(open ? item.key : null);
  });

  const nowTop = (minutesOfDay(now) / 60) * HOUR_PX;
  return (
    <section
      className="cal-week"
      data-days={cols}
      style={
        {
          "--hour-px": `${HOUR_PX}px`,
          "--cols": cols,
          "--lanes": lanes,
          // "12 PM" needs a little more room than "13:00".
          "--gutter": uses12h(i18n.language) ? "48px" : "44px",
        } as CSSProperties
      }
      aria-label={t("calendar.grid")}
      aria-busy={loading || undefined}
    >
      <div className="cal-week__head">
        <div className="cal-week__gutter" />
        {days.map((d) => {
          const isToday = sameDay(d, today);
          const due = deadlines.filter((item) => sameDay(item.start, d));
          return (
            <div key={toYmd(d)} className="cal-week__day" data-today={isToday || undefined}>
              <Button
                variant="bare"
                className="cal-week__daybtn"
                aria-current={isToday ? "date" : undefined}
                aria-pressed={sameDay(d, focusDay)}
                onClick={() => onFocusDay(d)}
              >
                <span className="cal-week__dow">
                  {dateFormat(i18n.language, { weekday: "short" }).format(d).replace(/\.$/, "")}
                </span>
                <span className="cal-week__num tabular">{d.getDate()}</span>
              </Button>
              {due.length > 0 && <Deadlines day={d} items={due} />}
            </div>
          );
        })}
      </div>
      {lanes > 0 && (
        <div className="cal-week__bars">
          <div className="cal-week__gutter cal-week__gutter--lane muted" title={t("calendar.allDay")}>
            <Icon name="calendar" size={14} label={t("calendar.allDay")} />
          </div>
          <div className="cal-week__barlane">
            {bars.map((b) => (
              <GridBar
                key={b.item.key}
                item={b.item}
                from={b.from}
                span={b.span}
                lane={b.lane}
                now={now}
                open={openKey === b.item.key}
                details={details}
                onOpen={onOpen}
              />
            ))}
          </div>
        </div>
      )}
      <div className="cal-week__scroll" ref={scroller}>
        <div className="cal-week__body">
          <Hours locale={i18n.language} />
          {days.map((d, i) => {
            const placed = laid[i] as Placed[];
            const isToday = sameDay(d, today);
            const ghost =
              gesture?.kind === "create" && gesture.dayIndex === i
                ? dragRange(d, gesture.colY0, gesture.moved ? gesture.colY1 : gesture.colY0)
                : null;
            return (
              <div
                key={toYmd(d)}
                className="cal-week__col"
                data-day={toYmd(d)}
                data-col-index={i}
                data-today={isToday || undefined}
                onPointerDown={(e) => startCreate(e, i)}
              >
                {loading && i % 2 === 1 && (
                  <Skeleton
                    shape="block"
                    className="cal-chip cal-chip--skeleton"
                    style={{ top: (9 + i) * HOUR_PX + 2, height: HOUR_PX - 4 }}
                  />
                )}
                {placed.map((p) => {
                  const g = gesture && gesture.item?.key === p.item.key && gesture.moved ? gesture : null;
                  return (
                    <GridItem
                      key={p.item.key}
                      item={p.item}
                      dayIndex={i}
                      top={p.top}
                      height={p.height}
                      col={p.col}
                      cols={p.cols}
                      movedMin={g?.kind === "move" ? g.dMin : 0}
                      movedDays={g?.kind === "move" ? g.dDay : 0}
                      grownMin={g?.kind === "resize" ? g.dMin : 0}
                      now={now}
                      editable={p.item.kind === "event" && canEditEvent(org, p.item.owner, me.user.id)}
                      open={openKey === p.item.key && !gesture}
                      details={details}
                      onOpen={onOpen}
                      onStart={startMove}
                    />
                  );
                })}
                {ghost && (
                  <div
                    className="cal-week__ghost"
                    style={{
                      top: (minutesOfDay(ghost.start) / 60) * HOUR_PX,
                      height:
                        ((ghost.end.getTime() - ghost.start.getTime()) / 3_600_000) * HOUR_PX ||
                        (yToMinutes(HOUR_PX / 2) / 60) * HOUR_PX,
                    }}
                    aria-hidden="true"
                  />
                )}
                {isToday && (
                  <div className="cal-week__now" style={{ top: nowTop }} title={t("calendar.now")} aria-hidden="true" />
                )}
              </div>
            );
          })}
          {emptyHint && (
            <p className="cal-week__empty" role="status">
              {emptyHint}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

/** The hours down the grid's side. */
const Hours = memo(function Hours({ locale }: { locale: string }) {
  return (
    <div className="cal-week__hours" aria-hidden="true">
      {HOURS.map((h) => (
        <div key={h} className="cal-week__hour">
          {h > 0 && <span className="cal-week__hour-label tabular">{hourLabel(locale, h)}</span>}
        </div>
      ))}
    </div>
  );
});

interface GridChipProps {
  item: CalItem;
  now: Date;
  open: boolean;
  details: (item: CalItem) => ReactNode;
  onOpen: (item: CalItem, open: boolean, dragged: boolean) => void;
}

/** An item of the whole day or of several, over the hours. */
const GridBar = memo(function GridBar({
  item,
  from,
  span,
  lane,
  now,
  open,
  details,
  onOpen,
}: GridChipProps & { from: number; span: number; lane: number }) {
  return (
    <EventChip
      item={item}
      variant="bar"
      now={now}
      style={{ gridColumn: `${from + 1} / span ${span}`, gridRow: lane + 1 }}
      open={open}
      onOpenChange={(o) => onOpen(item, o, false)}
      details={details(item)}
    />
  );
});

/**
 * One item in its day's column, told where it stands in plain numbers: while one is dragged, or drawn taller by its
 * edge, it alone draws (`movedMin`, `movedDays`, `grownMin`), never the rest of the week.
 */
const GridItem = memo(function GridItem({
  item: it,
  dayIndex,
  top,
  height,
  col,
  cols,
  movedMin,
  movedDays,
  grownMin,
  now,
  open,
  editable,
  details,
  onOpen,
  onStart,
}: GridChipProps & {
  dayIndex: number;
  /** Minutes from midnight, and how many it lasts. */
  top: number;
  height: number;
  col: number;
  cols: number;
  movedMin: number;
  movedDays: number;
  grownMin: number;
  /** Its hours change by dragging it: only for who may edit the event. */
  editable: boolean;
  onStart: (e: ReactPointerEvent<HTMLElement>, item: CalItem, dayIndex: number, kind: "move" | "resize") => void;
}) {
  // Across the column: the CSS lays the cluster's columns out from these (calendar.css).
  const at = {
    top: (top / 60) * HOUR_PX + 1,
    "--col": col,
    "--cols": cols,
  } as CSSProperties;
  // A reminder: a moment, one line at its time.
  if (it.kind === "reminder")
    return (
      <div className="cal-week__moment" data-measure={it.key} style={at}>
        <EventChip
          item={it}
          variant="moment"
          now={now}
          details={details(it)}
          open={open}
          onOpenChange={(o) => onOpen(it, o, false)}
        />
      </div>
    );
  return (
    <EventChip
      item={it}
      variant="block"
      now={now}
      style={{
        ...at,
        top: ((top + movedMin) / 60) * HOUR_PX + 1,
        // Its slot at the least: a title that needs more room makes it taller, never cut.
        minHeight: Math.max(20, (Math.max(SNAP_MIN, height + grownMin) / 60) * HOUR_PX - 2),
        ...(movedDays ? { transform: `translateX(calc(${movedDays * 100}% * ${cols}))` } : {}),
      }}
      measure={it.key}
      open={open}
      onOpenChange={(o) => onOpen(it, o, true)}
      details={details(it)}
      onPointerDown={editable ? (e) => onStart(e, it, dayIndex, "move") : undefined}
      resizeHandle={
        editable ? (
          <span
            className="cal-chip__resize"
            aria-hidden="true"
            onPointerDown={(e) => onStart(e, it, dayIndex, "resize")}
          />
        ) : null
      }
    />
  );
});
