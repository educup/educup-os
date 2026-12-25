import { Popover as RPopover, Tabs as RTabs } from "radix-ui";
import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { cx } from "../cx";
import { onScreenKeyboard } from "../device";
import {
  EMOJI_CATEGORIES,
  EMOJIS,
  type EmojiCategoryId,
  type EmojiEntry,
  emojiEntry,
  searchEmoji,
} from "../emoji-data";
import { ENGLISH_NO_MATCH, useKitWords } from "./KitWords";
import { type Stand, StandIn, useDressed, useResting } from "./resting";
import { EmptyState } from "./Surfaces";
import { Tabs } from "./Tabs";
import { SearchField } from "./Toolbar";

export interface EmojiPickerLabels {
  /** Accessible name of the picker ("Emojis"). */
  dialog: string;
  /** Search box label and placeholder ("Buscar emoji"). */
  search: string;
  /** The search's × while it has words ("Limpar busca"). */
  clearSearch?: string;
  /** "Usados recentemente". */
  recent: string;
  /** "Resultados". */
  results: string;
  categories: Record<EmojiCategoryId, string>;
}

/** Emoji per row in the grid (arrow keys move by this much up and down). */
export const EMOJI_COLUMNS = 8;
const COLUMN_KEYS = Array.from({ length: EMOJI_COLUMNS }, (_, i) => `c${i}`);
/** More rows than the picker shows as it opens. */
const FIRST_ROWS = 12;
const RECENT_KEY = "agentes:emoji-recent";
const RECENT_MAX = 16;

/** The last emoji picked here (this browser), newest first; empty when storage is off. */
export function readRecentEmoji(): string[] {
  try {
    const raw = globalThis.localStorage?.getItem(RECENT_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? list.filter((e): e is string => typeof e === "string").slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

export function rememberEmoji(emoji: string) {
  try {
    const next = [emoji, ...readRecentEmoji().filter((e) => e !== emoji)].slice(0, RECENT_MAX);
    globalThis.localStorage?.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Private mode or storage blocked: recents just aren't kept.
  }
}

interface Section {
  id: string;
  label: string;
  items: EmojiEntry[];
}

const chunk = <T,>(list: T[], size: number) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));

/**
 * The emoji panel: a search box, category tabs, and the emoji in grids
 * (one per category, "recently used" first). Arrow keys move in the grid,
 * Home/End jump to the row's ends, Enter picks; ArrowDown from the search
 * box enters the grid.
 */
export function EmojiPicker({
  labels,
  onPick,
  autoFocus = true,
  className,
}: {
  labels: EmojiPickerLabels;
  /** `pointer`: picked with a mouse or a finger, not with the keys. */
  onPick: (emoji: string, pointer: boolean) => void;
  /** The search box takes the focus as it shows (not when its tab was chosen with the keyboard). */
  autoFocus?: boolean;
  className?: string;
}) {
  const { noMatch = ENGLISH_NO_MATCH } = useKitWords();
  const id = useId();
  const [query, setQuery] = useState("");
  const [recent] = useState(readRecentEmoji);
  const [active, setActive] = useState(0);
  const grid = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  // How many categories after the ones it opens with have their emoji: one more a frame, each in the room kept for it.
  // Drawn all with the press, the picker showed once the ones nobody sees yet were laid out.
  const [further, setFurther] = useState(0);

  const sections: Section[] = useMemo(() => {
    if (query.trim()) return [{ id: "results", label: labels.results, items: searchEmoji(query) }];
    const recentItems = recent.flatMap((e) => {
      const entry = emojiEntry(e);
      return entry ? [entry] : [];
    });
    return [
      ...(recentItems.length > 0 ? [{ id: "recent", label: labels.recent, items: recentItems }] : []),
      ...EMOJI_CATEGORIES.map((c) => ({
        id: c,
        label: labels.categories[c],
        items: EMOJIS.filter((e) => e.category === c),
      })),
    ];
  }, [query, recent, labels]);

  // Rows across every section, each cell with its flat index (for roving focus).
  const layout = useMemo(() => {
    let count = 0;
    const rows: { section: string; cells: { entry: EmojiEntry; index: number }[] }[] = [];
    for (const s of sections) {
      for (const row of chunk(s.items, EMOJI_COLUMNS)) {
        const first = count;
        rows.push({ section: s.id, cells: row.map((entry, i) => ({ entry, index: first + i })) });
        count += row.length;
      }
    }
    // The categories that start within the first rows.
    const first = new Set(rows.slice(0, FIRST_ROWS).map((row) => row.section)).size;
    return { rows, first, count };
  }, [sections]);
  const pending = further < sections.length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `further` is why it runs again
  useEffect(() => {
    if (!pending) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => setFurther((n) => n + 1));
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [pending, further]);
  /** All of it now: a key or a tab goes where it isn't drawn yet. */
  const drawAll = () => {
    if (pending) flushSync(() => setFurther(sections.length));
  };
  const current = Math.min(active, Math.max(0, layout.count - 1));

  const focusCell = (index: number) => {
    drawAll();
    setActive(index);
    grid.current?.querySelector<HTMLButtonElement>(`[data-index="${index}"]`)?.focus();
    grid.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView?.({ block: "nearest" });
  };

  const pick = (emoji: string, pointer: boolean) => {
    rememberEmoji(emoji);
    onPick(emoji, pointer);
  };

  const onGridKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const r = layout.rows.findIndex((row) => row.cells.some((c) => c.index === current));
    const row = layout.rows[r];
    if (!row) return;
    const col = row.cells.findIndex((c) => c.index === current);
    const at = (ri: number, ci: number) => {
      const target = layout.rows[ri];
      return target ? (target.cells[Math.min(ci, target.cells.length - 1)]?.index ?? null) : null;
    };
    let next: number | null = null;
    if (e.key === "ArrowRight") next = Math.min(current + 1, layout.count - 1);
    else if (e.key === "ArrowLeft") next = Math.max(current - 1, 0);
    else if (e.key === "ArrowDown") next = at(r + 1, col);
    else if (e.key === "ArrowUp") {
      if (r === 0) {
        e.preventDefault();
        search.current?.focus();
        return;
      }
      next = at(r - 1, col);
    } else if (e.key === "Home") next = e.ctrlKey ? 0 : (row.cells[0]?.index ?? null);
    else if (e.key === "End") next = e.ctrlKey ? layout.count - 1 : (row.cells.at(-1)?.index ?? null);
    else return;
    e.preventDefault();
    if (next !== null) focusCell(next);
  };

  const jumpTo = (section: string) => {
    drawAll();
    setQuery("");
    const first = layout.rows.find((row) => row.section === section)?.cells[0]?.index;
    requestAnimationFrame(() => {
      const heading = grid.current?.querySelector<HTMLElement>(`[data-section="${section}"]`);
      heading?.scrollIntoView?.({ block: "start" });
      if (first !== undefined) setActive(first);
    });
  };

  return (
    <div className={cx("ac-emoji", className)}>
      <SearchField
        ref={search}
        size="sm"
        aria-label={labels.search}
        placeholder={labels.search}
        value={query}
        autoFocus={autoFocus}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        clearLabel={labels.clearSearch}
        onClear={
          labels.clearSearch
            ? () => {
                setQuery("");
                setActive(0);
              }
            : undefined
        }
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && layout.count > 0) {
            e.preventDefault();
            focusCell(0);
          } else if (e.key === "Enter" && query.trim()) {
            e.preventDefault();
            const first = layout.rows[0]?.cells[0]?.entry;
            if (first) pick(first.emoji, false);
          }
        }}
      />
      {!query.trim() && (
        <div className="ac-emoji__tabs">
          {EMOJI_CATEGORIES.map((c) => (
            <button
              key={c}
              type="button"
              className="ac-emoji__tab"
              aria-label={labels.categories[c]}
              title={labels.categories[c]}
              tabIndex={-1}
              onClick={() => jumpTo(c)}
            >
              <span aria-hidden="true">{EMOJIS.find((e) => e.category === c)?.emoji}</span>
            </button>
          ))}
        </div>
      )}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: arrow keys between the emoji buttons of every grid */}
      <div className="ac-emoji__scroll" ref={grid} onKeyDown={onGridKey}>
        {layout.count === 0 && (
          <div className="ac-media__empty" role="status">
            <EmptyState size="inline" title={noMatch(query.trim())} />
          </div>
        )}
        {sections.map((s, i) => {
          if (s.items.length === 0) return null;
          const drawn = i < layout.first + further;
          const rows = drawn ? layout.rows.filter((row) => row.section === s.id) : [];
          return (
            <div key={s.id} className="ac-emoji__section">
              <div className="ac-emoji__heading" id={`${id}-${s.id}`} data-section={s.id}>
                {s.label}
              </div>
              <div
                className="ac-emoji__rows"
                data-drawn={drawn || undefined}
                style={{ "--rows": Math.ceil(s.items.length / EMOJI_COLUMNS) } as CSSProperties}
              >
                {/* biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: the ARIA grid pattern (arrow keys move between cells) */}
                <table role="grid" aria-labelledby={`${id}-${s.id}`} className="ac-emoji__grid">
                  {/* The columns are set here, not by the first row: a section of fewer emoji than a row keeps the
                      cells' width and starts on the left, instead of spreading them across the row. */}
                  <colgroup>
                    {COLUMN_KEYS.map((k) => (
                      <col key={k} />
                    ))}
                  </colgroup>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.cells[0]?.index}>
                        {row.cells.map(({ entry, index }) => (
                          <td key={`${s.id}-${entry.emoji}`}>
                            <button
                              type="button"
                              className="ac-emoji__cell"
                              data-index={index}
                              tabIndex={index === current ? 0 : -1}
                              aria-label={entry.name}
                              title={entry.name}
                              onFocus={() => setActive(index)}
                              // A press leaves the focus where it is (a text box being written in): only the keys bring
                              // it to a cell.
                              onMouseDown={(e) => e.preventDefault()}
                              // Enter and Space click with no presses counted.
                              onClick={(e) => pick(entry.emoji, e.detail > 0)}
                            >
                              {entry.emoji}
                            </button>
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Another tab of the picker beside Emojis (the composer's GIFs and stickers, ADR 0091). `render` draws its panel:
 * `close` closes the picker (a pick that sends), `autoFocus` says the picker just opened on it.
 */
export interface PickerTab {
  id: string;
  label: string;
  render: (ctx: { close: () => void; autoFocus: boolean }) => ReactNode;
}

/**
 * One picker with tabs: Emojis first (today's picker), then `tabs`. It always opens on Emojis, what its button shows.
 * Only the panel it opens on takes the focus; a tab chosen with the arrows keeps it on the tabs.
 */
function TabbedPicker({
  labels,
  tabs,
  tabsLabel,
  onPick,
  close,
  autoFocus: first,
}: {
  labels: EmojiPickerLabels;
  tabs: PickerTab[];
  tabsLabel: string;
  onPick: (emoji: string, pointer: boolean) => void;
  close: () => void;
  /** The panel it opens on takes the focus. */
  autoFocus: boolean;
}) {
  const [tab, setTab] = useState("emoji");
  // Only while the first panel mounts: the panel of a tab chosen later leaves the focus on the tabs.
  const [autoFocus, setAutoFocus] = useState(first);
  useEffect(() => setAutoFocus(false), []);
  return (
    <Tabs
      value={tab}
      onValueChange={setTab}
      items={[{ value: "emoji", label: labels.dialog }, ...tabs.map((t) => ({ value: t.id, label: t.label }))]}
      label={tabsLabel}
      variant="segmented"
    >
      <RTabs.Content value="emoji" className="ac-picker__panel">
        <EmojiPicker labels={labels} autoFocus={autoFocus} onPick={onPick} />
      </RTabs.Content>
      {tabs.map((t) => (
        <RTabs.Content key={t.id} value={t.id} className="ac-picker__panel">
          {t.render({ close, autoFocus })}
        </RTabs.Content>
      ))}
    </Tabs>
  );
}

/** The least room over a text box for the picker to stand over all of it (its tabs, search and a few rows). */
const PICKER_LEAST = 320;

/**
 * Where the picker of a text box stands: over its button and all of the box's text. A box of its own for Radix, read
 * each time it is placed.
 */
function overText(stand: Stand, field: RefObject<HTMLElement | null>) {
  return {
    current: {
      getBoundingClientRect: () => {
        const at = stand.current?.getBoundingClientRect() ?? new DOMRect();
        const text = field.current?.getBoundingClientRect().top ?? at.top;
        // A draft that leaves no room over it: from the button after all.
        const top = text >= PICKER_LEAST ? Math.min(text, at.top) : at.top;
        return new DOMRect(at.left, top, at.width, at.bottom - top);
      },
      // What it follows as it grows and moves.
      get contextElement() {
        return field.current ?? undefined;
      },
    },
  };
}

/**
 * The picker in a glass popover from `trigger` (Radix: Esc closes, focus
 * returns to the trigger unless `onCloseAutoFocus` takes it elsewhere).
 * Closes after a pick, unless it writes in a `field`. With `tabs` it is one
 * picker with tabs (Emojis first) and `tabLabels` name it; without, the emoji
 * picker alone (reactions). On a phone's browser it opens without the on-screen
 * keyboard: a tap on the search brings it.
 */
export function EmojiPickerPopover(props: EmojiPickerPopoverProps) {
  const { trigger, open: controlled, onOpenChange } = props;
  const [own, setOwn] = useState(false);
  const open = controlled ?? own;
  const setOpen = (o: boolean) => {
    setOwn(o);
    onOpenChange?.(o);
  };
  // Closed since it was drawn, it is its trigger alone (`resting.tsx`).
  const { awake, given, stand } = useResting(open);
  const dressed = useDressed(
    trigger,
    {
      type: "button",
      "aria-haspopup": "dialog",
      "aria-expanded": open,
      "data-state": open ? "open" : "closed",
      ...given,
      onClick: (e: MouseEvent<HTMLElement>) => {
        if (!e.defaultPrevented) setOpen(!open);
      },
    },
    stand,
  );
  return (
    <>
      {dressed}
      {awake && <PickerLayer {...props} open={open} onOpenChange={setOpen} stand={stand} />}
    </>
  );
}

export interface EmojiPickerPopoverProps {
  /** A focusable element with an accessible name ("Reagir"). */
  trigger: ReactNode;
  labels: EmojiPickerLabels;
  onPick: (emoji: string, pointer: boolean) => void;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
  /** More tabs after Emojis (the composer's GIFs and stickers). */
  tabs?: PickerTab[];
  /** With `tabs`: the picker's name ("Emojis, GIFs e figurinhas") and its tab list's. */
  tabLabels?: { dialog: string; tabs: string };
  /**
   * The text box the emoji go into: a mouse or a finger picks as many as it wants, the picker open beside the text,
   * whose focus doesn't close it. A pick with the keys closes it, back to the text. The picker stays over the box's
   * top too, where the box is higher than its button (a text of several lines), so what is picked shows.
   */
  field?: RefObject<HTMLElement | null>;
}

/** The picker itself, with all of Radix's around it: mounted the first time it opens. */
function PickerLayer({
  labels,
  onPick,
  side = "top",
  align = "end",
  open,
  onOpenChange: setOpen,
  onCloseAutoFocus,
  tabs,
  tabLabels,
  field,
  stand,
}: EmojiPickerPopoverProps & { open: boolean; onOpenChange: (open: boolean) => void; stand: Stand }) {
  const tabbed = Boolean(tabs?.length);
  const pick = (emoji: string, pointer: boolean) => {
    onPick(emoji, pointer);
    if (!field || !pointer) setOpen(false);
  };
  const autoFocus = !onScreenKeyboard();
  const [place] = useState(() => field && overText(stand, field));
  return (
    <RPopover.Root open={open} onOpenChange={setOpen}>
      {place && <RPopover.Anchor virtualRef={place} />}
      <RPopover.Trigger asChild>
        <StandIn stand={stand} />
      </RPopover.Trigger>
      <RPopover.Portal>
        <RPopover.Content
          className={cx("ac-menu ac-emoji-popover", tabbed && "ac-picker")}
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={16}
          role="dialog"
          aria-label={tabbed ? (tabLabels?.dialog ?? labels.dialog) : labels.dialog}
          onOpenAutoFocus={(e) => {
            if (autoFocus) return;
            // The picker itself, not its search: the on-screen keyboard would cover half of it.
            e.preventDefault();
            if (e.currentTarget instanceof HTMLElement) e.currentTarget.focus({ preventScroll: true });
          }}
          onFocusOutside={(e) => {
            if (e.target instanceof Node && field?.current?.contains(e.target)) e.preventDefault();
          }}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          {open &&
            (tabs && tabbed ? (
              <TabbedPicker
                labels={labels}
                tabs={tabs}
                tabsLabel={tabLabels?.tabs ?? labels.dialog}
                onPick={pick}
                close={() => setOpen(false)}
                autoFocus={autoFocus}
              />
            ) : (
              <EmojiPicker labels={labels} onPick={pick} autoFocus={autoFocus} />
            ))}
        </RPopover.Content>
      </RPopover.Portal>
    </RPopover.Root>
  );
}
