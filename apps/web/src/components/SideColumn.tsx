import type { Artifact } from "@agenteschat/client";
import { isLiveFileKind, useArtifacts } from "@agenteschat/client";
import { relativeTime } from "@agenteschat/client/lib/format";
import { Button, CloseButton, cx, Icon } from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { type ReactNode, type RefObject, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useArtifactViewer, useAuthorName } from "@/components/artifacts/viewer-context";
import { DrivePreview } from "@/components/drive/DrivePreview";
import { useOpenLive } from "@/components/live/open";
import { useOrg } from "@/components/org-context";
import { type GripDock, PanelGrip, SIDE_COLUMN_DOCK } from "@/components/PanelGrip";
import { useNow } from "@/hooks/useNow";
import { leaveAnimated } from "@/lib/leave";
import { recentFilesFilters } from "@/lib/prefetch";
import { STORAGE_KEYS, storage, storedStrings } from "@/lib/storage";
import "./side-column.css";

/** Files listed before "See all". */
const FILES = 3;

/**
 * The column's header (a panel's, threads.css): its title and the × that closes it, as tall as the conversation's
 * header beside it (`--side-head-h`, set by `SideSheet`), so the lines under the two meet.
 */
export function SideHead({ onClose }: { onClose?: (() => void) | undefined }) {
  const { t } = useTranslation();
  return (
    <header className="channel__header side-col__head">
      <h2 className="channel__title side-col__title">{t("sideColumn.title")}</h2>
      {onClose && <CloseButton className="side-col__close" onClick={onClose} />}
    </header>
  );
}

/**
 * A section of a conversation's right column (a DM's details, a channel's files), headed as the sidebar's own parts
 * are (layout.css `.sidebar__section--part`). The chevron follows the title and count, with the action ("See all")
 * at the row's end. The toggle spans the whole row under the action. Hovering it brightens the words.
 * The header stays on top while the body scrolls. Folding unmounts the body so pictures stop polling.
 * The person's choice applies across conversations (`sideColumnFolded`). A header without children cannot fold.
 */
export function SideSection({
  id,
  title,
  count,
  action,
  children,
  className,
}: {
  /** What the person's fold is kept by. */
  id: string;
  title: string;
  /** How many: a number, or a word for more than the list holds ("50+"). */
  count?: number | string;
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const bodyId = useId();
  const [folded, toggle] = useFolded(id);
  const folds = children !== undefined && children !== null && children !== false;
  const open = folds && !folded;
  const words = (
    <>
      <span className="side-sec__title">{title}</span>
      {count !== undefined && <span className="side-sec__count">{count}</span>}
    </>
  );
  return (
    <section className={cx("side-sec", className)} aria-label={title} data-folded={(folds && folded) || undefined}>
      <div className="side-sec__head">
        {folds ? (
          <Button
            variant="ghost"
            className="side-sec__toggle"
            aria-expanded={open}
            aria-controls={open ? bodyId : undefined}
            onClick={toggle}
          >
            {words}
          </Button>
        ) : (
          <span className="side-sec__toggle side-sec__toggle--still">{words}</span>
        )}
        {/* A press on it lands on the toggle's hit area under it. */}
        {folds && <Icon name="chevronDown" size={14} className="side-sec__chev" />}
        {action && <span className="side-sec__action">{action}</span>}
      </div>
      {open && (
        <div id={bodyId} className="side-sec__body">
          {children}
        </div>
      )}
    </section>
  );
}

/** Whether the person folded the section `id`, kept per person and workspace in this browser, and what folds it. */
function useFolded(id: string): [boolean, () => void] {
  const { org, me } = useOrg();
  const key = `${STORAGE_KEYS.sideColumnFolded}.${me.user.id}.${org.id}`;
  const [folded, setFolded] = useState(() => storedStrings(key).includes(id));
  // Again each time a kept conversation comes back on screen: another one's column may have folded it meanwhile.
  useLayoutEffect(() => setFolded(storedStrings(key).includes(id)), [key, id]);
  const toggle = () => {
    const rest = storedStrings(key).filter((k) => k !== id);
    storage.set(key, JSON.stringify(folded ? rest : [...rest, id]));
    setFolded(!folded);
  };
  return [folded, toggle];
}

/** What `useRecentFiles` read: the newest files to list, and whether its first read is still out. */
export interface RecentFilesRead {
  shown: Artifact[];
  pending: boolean;
}

/**
 * The conversation's newest files (a DM is a conversation too), newest change first; blocks and polls stay in their
 * messages (`inDrive: false`). The column reads them once, waits on that read and hands it to `RecentFiles`: two reads
 * of one list hear its answer in turn, so the column's other sections showed a frame before the files pushed them down.
 */
export { recentFilesFilters };

export function useRecentFiles(channelId: string): RecentFilesRead {
  const { org } = useOrg();
  const files = useArtifacts(org.id, recentFilesFilters(channelId));
  return {
    shown: (files.artifacts ?? []).filter((a) => a.inDrive !== false).slice(0, FILES),
    pending: files.isPending,
  };
}

/**
 * The files `useRecentFiles` read: each opens where a file clicked in the conversation does (a live file beside it,
 * the rest in the viewer); "See all" opens the Drive on this conversation's files. None: nothing, unless the section
 * is the column's only one (`alone`), which then says where files will show.
 */
export function RecentFiles({
  channelId,
  files,
  alone = false,
}: {
  channelId: string;
  files: RecentFilesRead;
  alone?: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { shown } = files;
  const title = t("sideColumn.files");
  if (shown.length === 0) {
    if (!alone || files.pending) return null;
    return (
      <SideSection id="files" title={title}>
        <p className="side-sec__empty">{t("sideColumn.filesEmpty")}</p>
      </SideSection>
    );
  }
  return (
    <SideSection
      id="files"
      title={title}
      action={
        <Link to="/org/$orgId/drive" params={{ orgId: org.id }} search={{ in: channelId }} className="side-sec__all">
          {t("sideColumn.seeAllFiles")}
        </Link>
      }
    >
      <ul className="side-rows">
        {shown.map((a) => (
          <FileLine key={a.id} file={a} />
        ))}
      </ul>
    </SideSection>
  );
}

/**
 * The file itself in small (`DrivePreview`: an image's thumbnail, a document's page, a table's cells), in the faces'
 * place, then its name kept to one line with an ellipsis (the whole name on hover) and when it last changed at the
 * line's end; who changed it under the name.
 */
function FileLine({ file: a }: { file: Artifact }) {
  const { t, i18n } = useTranslation();
  const { me } = useOrg();
  const viewer = useArtifactViewer();
  const openLive = useOpenLive();
  const authorName = useAuthorName();
  const whenAt = (at: number) => relativeTime(t, i18n.language, a.updatedAt, new Date(at));
  const now = useNow(60_000, whenAt);
  const live = isLiveFileKind(a.kind);
  const who =
    a.updatedBy.type === "person" && a.updatedBy.id === me.user.id ? t("sideColumn.you") : authorName(a.updatedBy);
  return (
    <li>
      <Button
        variant="ghost"
        className="side-row side-row--press"
        // A live file opens beside the conversation, the rest in the viewer (a dialog).
        aria-haspopup={live ? undefined : "dialog"}
        title={a.title}
        onClick={() => (live ? openLive(a.id) : viewer.open(a.id))}
      >
        <DrivePreview artifact={a} size="xs" />
        <span className="side-row__text">
          <span className="side-row__line ac-captop">
            <span className="side-row__title">{a.title}</span>
            <time className="side-row__time" dateTime={a.updatedAt}>
              {whenAt(now)}
            </time>
          </span>
          <span className="side-row__sub side-row__sub--name" title={who}>
            {who}
          </span>
        </span>
      </Button>
    </li>
  );
}

/** How soon after the person's toggle a column that comes or goes glides (a page's first paint never does). */
const MOVED_MS = 600;

/**
 * On the column (`.members-side`): marks the one on screen for side-column.css. React takes a ref off what a kept
 * conversation hides, and gives it back before that one paints again.
 */
export function markShown(column: HTMLElement | null) {
  if (!column) return;
  column.dataset.shown = "";
  return () => {
    delete column.dataset.shown;
  };
}

/** Not one a kept conversation left in the page: React's `<Activity>` hides those with an inline `display: none`. */
const SHOWN = ':not([style*="display: none"])';
const shownIn = (pages: HTMLElement, selector: string) =>
  pages.querySelector<HTMLElement>(`:scope > ${selector}${SHOWN}`);

/** How long a leaving column's copy stays (`leaveAnimated`), a little over its glide. */
const LEFT_MS = 400;
/** The messages held at a width (`holdMessages`), and what lets go of each. */
const held = new WeakMap<HTMLElement, () => void>();

/** Its width to the fraction: rounded, words that just fit would wrap once more as the glide ends. */
const widthOf = (el: HTMLElement | null | undefined) => el?.getBoundingClientRect().width ?? 0;

/** The messages beside the column, in the conversation on screen. */
const messagesIn = (pages: HTMLElement) =>
  shownIn(pages, ".shell__main")?.querySelector<HTMLElement>(
    ":scope > .channel__body > .channel__col > .channel__messages",
  );

/**
 * While the column glides, the messages beside it stand at the `width` they end with: they are laid out once, and only
 * the sheet around them, its header and the composer follow the column's edge. Laid out at every width on the way, each
 * frame of the glide cost a long conversation its whole screen. Returns what lets go of them.
 */
function holdMessages(list: HTMLElement | null | undefined, width: number): () => void {
  // No layout (a test's page): nothing to hold.
  if (!list || width <= 0) return () => {};
  held.get(list)?.();
  Object.assign(list.style, { boxSizing: "border-box", width: `${width}px`, contain: "size" });
  const letGo = () => {
    if (held.get(list) !== letGo) return;
    held.delete(list);
    for (const name of ["box-sizing", "width", "contain"]) list.style.removeProperty(name);
  };
  held.set(list, letGo);
  return letGo;
}
/** The grip measures the column on screen, among the ones kept. */
const SHOWN_COLUMN_DOCK: GripDock = { ...SIDE_COLUMN_DOCK, panel: `${SIDE_COLUMN_DOCK.panel}${SHOWN}` };

/**
 * The docked right column as a sheet of its own (side-column.css): beside the conversation's page on the work's sheet
 * (`pages`), which steps back so both stand on the sidebar's paper, 8 apart, as a file's page and its conversation do.
 * Its handle is the gap between them (`PanelGrip`, its width on `pages`). Opened or closed by hand (`moved`, when the
 * toggle was pressed), it glides in and out, the page giving it its room as it comes (`leaveAnimated` plays the exit).
 */
export function SideSheet({
  pages,
  moved,
  children,
}: {
  pages: HTMLElement;
  moved: RefObject<number>;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const head = useRef<{ of: Element; stop: () => void } | null>(null);
  // The column stays in the page with its conversation while that one is kept off screen. Each time it comes back, before
  // it paints: the width the person gave another conversation's column meanwhile (the grip reads it as it mounts), its
  // sections from their top, and whoever joined meanwhile standing there already, no arrival played again.
  const widthKey = `${SIDE_COLUMN_DOCK.key}.${me.user.id}.${org.id}`;
  const [width, setWidth] = useState(() => storage.get(widthKey));
  const scrolled = useRef(new Set<HTMLElement>());
  useLayoutEffect(() => {
    setWidth(storage.get(widthKey));
    const sheet = shownIn(pages, ".members-side:not([data-leaving])");
    if (!sheet) return;
    for (const row of sheet.querySelectorAll("[data-arriving]")) row.removeAttribute("data-arriving");
    // Asked of what was scrolled alone: reading where every column stands would lay the page out.
    for (const el of scrolled.current) el.scrollTop = 0;
    scrolled.current.clear();
    const note = (e: Event) => e.target instanceof HTMLElement && scrolled.current.add(e.target);
    sheet.addEventListener("scroll", note, { capture: true, passive: true });
    return () => sheet.removeEventListener("scroll", note, { capture: true });
  }, [pages, widthKey]);
  useLayoutEffect(() => {
    const sheet = shownIn(pages, ".members-side:not([data-leaving])");
    // Never pressed (0): a page drawn within its first 600 ms of `performance.now()` would read as just toggled.
    const byHand = () => moved.current > 0 && performance.now() - moved.current < MOVED_MS;
    // Only its own glide ends it: what moves inside it (a row coming in) bubbles up here too.
    let letGo = () => {};
    const entered = (e: AnimationEvent) => {
      if (!sheet || e.target !== sheet) return;
      delete sheet.dataset.entering;
      letGo();
    };
    if (sheet && byHand()) {
      const list = messagesIn(pages);
      if (list) held.get(list)?.();
      // Beside another column still on its way out, the room the messages end with isn't the room they have now.
      if (!pages.querySelector(":scope > .members-side[data-leaving]")) letGo = holdMessages(list, widthOf(list));
      sheet.dataset.entering = "";
      sheet.addEventListener("animationend", entered);
    }
    return () => {
      sheet?.removeEventListener("animationend", entered);
      letGo();
      if (!sheet || !byHand()) return;
      // All read before anything changes: the room the column gives back is its own and the gap before it.
      const list = messagesIn(pages);
      const gap = Number.parseFloat(getComputedStyle(sheet).marginLeft) || 0;
      const own = sheet.offsetWidth;
      const width = list ? widthOf(list) + widthOf(sheet) + gap : 0;
      // Its width and its header's height stay with the copy that leaves: the work's sheet loses both as it goes.
      sheet.style.setProperty("--side-col-w", `${own}px`);
      sheet.style.setProperty("--side-head-h", pages.style.getPropertyValue("--side-head-h"));
      leaveAnimated([sheet]);
      setTimeout(holdMessages(list, width), LEFT_MS);
    };
  }, [pages, moved]);
  // Its header as tall as the page's (`SideHead`), followed as that one grows or another takes its place.
  const lastHeadH = useRef<string>("");
  useLayoutEffect(() => {
    const of = shownIn(pages, ".shell__main")?.querySelector(":scope > .channel__header") ?? null;
    if (head.current?.of === of) return;
    head.current?.stop();
    head.current = null;
    if (!(of instanceof HTMLElement)) return;
    const fit = (height: number) => {
      const next = `${Math.round(height)}px`;
      if (next === lastHeadH.current) return;
      lastHeadH.current = next;
      pages.style.setProperty("--side-head-h", next);
    };
    // First with the frame's own layout, before it is drawn: read here, it was one of the page's own, and one more after.
    // And always the height it is told: asked for on each frame of a glide or a drag, the page was laid out again.
    const watch =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(([entry]) => fit(entry?.borderBoxSize?.[0]?.blockSize ?? of.offsetHeight))
        : null;
    if (watch) watch.observe(of);
    else fit(of.offsetHeight);
    head.current = { of, stop: () => watch?.disconnect() };
  });
  useLayoutEffect(
    () => () => {
      head.current?.stop();
      head.current = null;
      lastHeadH.current = "";
      pages.style.removeProperty("--side-head-h");
    },
    [pages],
  );
  return createPortal(
    <>
      {children}
      <PanelGrip
        key={width ?? ""}
        work={pages}
        dock={SHOWN_COLUMN_DOCK}
        label={t("sideColumn.resize")}
        hint={t("live.conversation.resizeHint")}
        className="side-col-grip"
      />
    </>,
    pages,
  );
}
