import { Dialog as RDialog } from "radix-ui";
import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { cx } from "../cx";
import { useLatest } from "../hooks/useLatest";
import { Kbd } from "./Kbd";

export interface PaletteItem {
  key: string;
  /** "Ir para", "Pedir a um agente". Consecutive items share the heading. */
  group: string;
  label: string;
  /** "canal", "agente · PM", "configurações". */
  sub?: string;
  /** A time at the row's end ("12 min"): every row's ends on one edge. */
  trail?: string;
  /** A small leading mark (an avatar, an icon). */
  mark?: ReactNode;
  /** Extra words to match ("settings", the handle). */
  keywords?: string;
  /** Shown only for a typed query (an agent's tabs, a setting's options): the open palette stays short. */
  searchOnly?: boolean;
  /**
   * Whose option it is (an agent's name and handle, on each of its tabs and settings): a query of these words alone
   * finds the subject, not every option of it, so "ada" lists Ada once; one more word ("ada model") finds the option.
   */
  subject?: string;
  onSelect: () => void;
}

const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/** What a query is looked for in, worked out once for each item: a large workspace lists thousands, at every letter. */
const folded = new WeakMap<PaletteItem, { hay: string; subject: string | null }>();
function foldedOf(item: PaletteItem) {
  let words = folded.get(item);
  if (!words) {
    words = {
      hay: fold(`${item.label} ${item.sub ?? ""} ${item.keywords ?? ""}`),
      subject: item.subject ? fold(item.subject) : null,
    };
    folded.set(item, words);
  }
  return words;
}

/**
 * Items whose label, sub or keywords contain every word of the query (accents and case ignored), but not an option
 * whose `subject` holds every word of it. With no query, everything but the `searchOnly` ones.
 */
export function filterPalette(items: PaletteItem[], query: string): PaletteItem[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return items.filter((i) => !i.searchOnly);
  return items.filter((i) => {
    const { hay, subject } = foldedOf(i);
    if (!words.every((w) => hay.includes(w))) return false;
    return !subject || !words.every((w) => subject.includes(w));
  });
}

/** Rows are drawn a block at a time, as the list is scrolled near them. */
const BLOCK = 40;
/** A heading's height with the gap under it. */
const HEADING = 26;
const windows = () => typeof IntersectionObserver !== "undefined";

/**
 * Which blocks of a list of `count` rows are drawn: the first, the one with the row `current` (the field names it for
 * a screen reader), and each one scrolled near, from then on. `key`: another list (another query) starts over. The rest
 * stand at the height their rows will have, so the scroll bar and every place in the list are the same.
 */
function useDrawnBlocks(key: string, current: number) {
  const [near, setNear] = useState<{ key: string; blocks: ReadonlySet<number> }>({ key, blocks: new Set() });
  const seen = useRef<IntersectionObserver | null>(null);
  const latest = useRef(key);
  useEffect(() => {
    latest.current = key;
  }, [key]);
  useEffect(() => () => seen.current?.disconnect(), []);
  /** On a block that waits: watched until it is drawn. */
  const wait = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    seen.current ??= new IntersectionObserver(
      (entries) => {
        const came = entries
          .filter((e) => e.isIntersecting)
          .map((e) => Number((e.target as HTMLElement).dataset.block));
        if (came.length === 0) return;
        const now = latest.current;
        setNear((was) => ({ key: now, blocks: new Set([...(was.key === now ? was.blocks : []), ...came]) }));
      },
      { root: el.parentElement, rootMargin: "800px 0px" },
    );
    const io = seen.current;
    io.observe(el);
    return () => io.unobserve(el);
  }, []);
  const drawn = (block: number) =>
    !windows() || block === 0 || block === Math.floor(current / BLOCK) || (near.key === key && near.blocks.has(block));
  return { drawn, wait };
}

/**
 * ⌘K: go anywhere or ask an agent. Glass over the app; type to filter,
 * arrows to move, Enter to go, Esc to close. `extra(q)` adds items built from
 * the query ("Pedir à Ada: …"), after the filtered ones.
 */
export function CommandPalette({
  open,
  onOpenChange,
  items,
  extra,
  label,
  placeholder,
  listLabel,
  emptyText,
  closeHint = "esc",
  onLit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Given as a function, it is told whether something is typed: the `searchOnly` ones only need working out then. */
  items: PaletteItem[] | ((typed: boolean) => PaletteItem[]);
  extra?: (query: string) => PaletteItem[];
  label: string;
  placeholder: string;
  listLabel: string;
  emptyText: (query: string) => ReactNode;
  closeHint?: string;
  /**
   * The lit row, as it changes: what Enter would choose, once something was typed or a row was pointed at or stepped to
   * (the row lit as it opens is nobody's choice). Undefined: none, or closed.
   */
  onLit?: (item: PaletteItem | undefined) => void;
}) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [touched, setTouched] = useState(false);
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // Cleared while it opens, not in an effect after: one would wipe the letters typed before it ran.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQ("");
      setActive(0);
      setTouched(false);
    }
  }
  const typed = q.trim() !== "";
  const all = useMemo(() => {
    if (!open) return [];
    return typeof items === "function" ? items(typed) : items;
  }, [open, items, typed]);
  const shown = useMemo(
    () => (open ? [...filterPalette(all, q), ...(extra ? extra(q) : [])] : []),
    [open, all, extra, q],
  );
  const current = Math.min(active, Math.max(0, shown.length - 1));
  const lit = open && touched ? shown[current] : undefined;
  const say = useLatest(onLit);
  // biome-ignore lint/correctness/useExhaustiveDependencies: said again only for another row, not for a new list of the same ones
  useEffect(() => {
    say.current?.(lit);
    return () => say.current?.(undefined);
  }, [lit?.key]);
  const choose = (item: PaletteItem | undefined) => {
    if (!item) return;
    onOpenChange(false);
    item.onSelect();
  };
  const optionId = (i: number) => `${listId}-${i}`;
  const { drawn, wait } = useDrawnBlocks(q, current);
  // Moved by the arrows, the row they are on comes into view, as in any list; under the pointer it is there already.
  const byKey = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each time an arrow moves to another row
  useLayoutEffect(() => {
    if (!byKey.current) return;
    byKey.current = false;
    document.getElementById(optionId(current))?.parentElement?.scrollIntoView?.({ block: "nearest" });
  }, [current]);
  const row = (item: PaletteItem, i: number) => {
    const heading = item.group !== shown[i - 1]?.group;
    return (
      <div key={item.key} role="presentation">
        {heading && (
          <div className="ac-menu__heading" role="presentation">
            {item.group}
          </div>
        )}
        <div
          id={optionId(i)}
          role="option"
          tabIndex={-1}
          aria-selected={i === current}
          aria-setsize={shown.length}
          aria-posinset={i + 1}
          data-active={i === current || undefined}
          className={cx("ac-menu__item", "ac-palette__item")}
          onPointerMove={() => {
            setActive(i);
            setTouched(true);
          }}
          onClick={() => choose(item)}
          onKeyDown={() => {}}
        >
          <span className="ac-menu__leading ac-palette__mark">{item.mark}</span>
          <span className="ac-palette__text">
            <span className="ac-palette__label">{item.label}</span>
            {item.sub && <span className="ac-palette__sub">{item.sub}</span>}
          </span>
          {i === current && <Kbd className="ac-palette__enter">↵</Kbd>}
          {item.trail && <span className="ac-palette__trail">{item.trail}</span>}
        </div>
      </div>
    );
  };
  const blocks: ReactNode[] = [];
  for (let at = 0; at < shown.length; at += BLOCK) {
    const rows = shown.slice(at, at + BLOCK);
    const block = at / BLOCK;
    if (drawn(block)) {
      blocks.push(<Fragment key={block}>{rows.map((item, n) => row(item, at + n))}</Fragment>);
      continue;
    }
    const headings = rows.filter((item, n) => item.group !== shown[at + n - 1]?.group).length;
    blocks.push(
      <div
        key={block}
        ref={wait}
        role="presentation"
        data-block={block}
        // Its rows, the list's 2px between them, and their headings.
        style={{
          height: `calc(${rows.length} * var(--option-h) + ${(rows.length - 1) * 2 + headings * HEADING}px)`,
          flexShrink: 0,
        }}
      />,
    );
  }
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal>
        <RDialog.Overlay className="ac-palette__scrim" />
        <RDialog.Content
          className="ac-palette ac-glass"
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            input.current?.focus();
          }}
        >
          <RDialog.Title className="ac-visually-hidden">{label}</RDialog.Title>
          <div className="ac-palette__q">
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true" className="ac-palette__icon">
              <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.7" />
              <path d="m12.5 12.5 3 3" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
            <input
              ref={input}
              role="combobox"
              aria-label={label}
              aria-expanded={shown.length > 0}
              aria-controls={listId}
              aria-activedescendant={shown.length > 0 ? optionId(current) : undefined}
              aria-autocomplete="list"
              placeholder={placeholder}
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setActive(0);
                setTouched(true);
                if (list.current) list.current.scrollTop = 0;
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  if (shown.length < 2) return;
                  const step = e.key === "ArrowDown" ? 1 : -1;
                  byKey.current = true;
                  setActive((current + step + shown.length) % shown.length);
                  setTouched(true);
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  choose(shown[current]);
                }
              }}
            />
            <Kbd>{closeHint}</Kbd>
          </div>
          <div className="ac-palette__list" role="listbox" ref={list} id={listId} aria-label={listLabel}>
            {shown.length === 0 ? (
              // "Nothing matches" answers a typed query: with none typed, the list just stays empty.
              q.trim() ? (
                <p className="ac-palette__empty">{emptyText(q)}</p>
              ) : null
            ) : (
              blocks
            )}
          </div>
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}
