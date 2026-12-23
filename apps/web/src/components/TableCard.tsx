import { linkPill } from "@agenteschat/client/lib/link-pills";
import { plainInline, type TableAlign } from "@agenteschat/client/lib/markdown";
import { parseFileLink, parseMessageLink } from "@agenteschat/client/lib/message-links";
import {
  linkSite,
  TABLE_PREVIEW_ROWS,
  type TableColumnKind,
  tableCellRead,
  tableColumnKinds,
  tablePreviewed,
  tableTsv,
} from "@agenteschat/client/lib/table";
import { Button, cx, Dialog, DialogBody, Icon } from "@agenteschat/ui";
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AppLink } from "@/chat/AppLink";
import { SiteIcon } from "@/components/browser/SiteIcon";
import { CopyCode } from "@/components/CodeBlock";
import { useGrowFrom } from "@/lib/grow";
import { ownOrigins } from "@/lib/public-origin";
import { inAppPath } from "@/lib/web-push";
// The site's icon tile in a link cell (`.brw-site-icon`), in a document too, where no browser card loads it.
import "./browser/browser.css";

/** How a cell's Markdown shows as words (the message's or the document's own inline renderer). */
type TableInline = (text: string, key: string) => ReactNode;

/**
 * A Markdown table in a message or a document, in the code card's frame: "Table · N rows" on top with Copy (the cells
 * split by tabs, as a spreadsheet takes them) and Full screen, then the table. Each column lays out by what its cells
 * hold (`tableColumnKinds`, shared with the phone app), so the table fits the width it has before it scrolls: a column
 * that only counts the rows stays narrow, numbers, short words and links stay on one line (a link as its site's icon
 * and name), and only longer text wraps. A wider one scrolls sideways inside the card with its first column standing
 * still (the first two when the first only counts the rows). In a message (`preview`) a long table shows its first
 * rows and ends in "See all N rows"; full screen grows out of the card, as the code card's does, with the header and
 * the first column standing still.
 *
 * The root keeps `md__table`: a bubble widens to hold it and gives it the code card's margins (chat/looks.css), and
 * the wiki editor reads a pasted one back as a table. Its own look is under `.table-card`, so the other tables that
 * use `md__table` (a chart's table view, the wiki editor's) stay as they are.
 */
export function TableCard({
  header,
  rows,
  align,
  inline,
  preview = false,
}: {
  header: string[];
  rows: string[][];
  align: TableAlign[];
  inline: TableInline;
  preview?: boolean;
}) {
  const { t } = useTranslation();
  // From every row, the hidden ones too: the card and its full screen lay the columns out the same way.
  const kinds = useMemo(
    () =>
      tableColumnKinds(
        rows.map((r) => r.map(tableCellRead)),
        header.length,
      ),
    [rows, header.length],
  );
  const tsv = useMemo(
    () =>
      tableTsv(
        header.map(copiedCell),
        rows.map((r) => r.map(copiedCell)),
      ),
    [header, rows],
  );
  const cut = preview && tablePreviewed(rows.length);
  const [open, setOpen] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const remember = useGrowFrom(open, card, ".table-viewer");
  const expand = () => {
    remember();
    setOpen(true);
  };
  const grid = { header, align, kinds, inline };

  return (
    <div className="md__table table-card" ref={card}>
      <div className="table-card__top ac-actline">
        <span className="table-card__label">{t("common.tableRows", { count: rows.length })}</span>
        <span className="ac-acts">
          <CopyCode text={tsv} />
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon="expand"
            aria-label={t("common.fullScreen")}
            title={t("common.fullScreen")}
            onClick={expand}
          />
        </span>
      </div>
      <TableScroll {...grid} rows={cut ? rows.slice(0, TABLE_PREVIEW_ROWS) : rows} />
      {cut && (
        <button type="button" className="table-card__more" onClick={expand}>
          {t("common.tableSeeAll", { count: rows.length })}
          <Icon name="chevronRight" size={16} inline />
        </button>
      )}
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={t("common.table")}
        subtitle={t("common.tableRowCount", { count: rows.length })}
        closeLabel={t("common.close")}
        size="full"
        className="table-viewer"
        actions={<CopyCode text={tsv} />}
      >
        <DialogBody className="table-viewer__body">
          <TableScroll {...grid} rows={rows} />
        </DialogBody>
      </Dialog>
    </div>
  );
}

/** What a table's look depends on, as last written on it. */
interface TableLook {
  /** The sides with more columns past them (`data-more`); undefined: it all fits. */
  more: "start" | "end" | "both" | undefined;
  /** The first standing column's width, all of theirs, and our scrollbar's height, in px. */
  first: number;
  standing: number;
  bar: number;
}
interface WatchedTable {
  box: HTMLElement;
  scroller: HTMLElement;
  standing: HTMLElement[];
  look: TableLook;
}

/** The tables a conversation holds, by each element watched for them: one observer, so they are measured together. */
const watched = new Map<Element, WatchedTable>();
let sizes: ResizeObserver | null = null;
let sizesOf: typeof ResizeObserver | null = null;

/** Null: it isn't laid out for the reader (its row is off screen), or it all fits and always did. Nothing to write. */
function readTable({ scroller: el, standing, look }: WatchedTable): TableLook | null {
  const width = el.clientWidth;
  const past = el.scrollWidth - width;
  if (past <= 1 && !look.more) return null;
  const start = el.scrollLeft > 1;
  const end = el.scrollLeft < past - 1;
  return {
    more: start && end ? "both" : start ? "start" : end ? "end" : undefined,
    first: standing[0]?.offsetWidth ?? 0,
    standing: standing.reduce((w, th) => w + th.offsetWidth, 0),
    bar: Math.max(0, el.offsetHeight - el.clientHeight),
  };
}

function writeTable(table: WatchedTable, next: TableLook) {
  const { box, scroller, look } = table;
  if (next.first !== look.first) scroller.style.setProperty("--table-card-stick", `${next.first}px`);
  if (next.standing !== look.standing) scroller.style.scrollPaddingLeft = `${next.standing}px`;
  // The fade stops above our scrollbar, which it would otherwise cover at its end.
  if (next.bar !== look.bar) box.style.setProperty("--table-card-bar", `${next.bar}px`);
  if (next.more !== look.more) {
    if (next.more) box.dataset.more = next.more;
    else delete box.dataset.more;
  }
  table.look = next;
}

/** Reads every table before writing on any: a write between two reads lays the page out again for each table. */
function measureTables(tables: Iterable<WatchedTable>) {
  const reads = [...tables].map((table) => ({ table, next: readTable(table) }));
  for (const { table, next } of reads) if (next) writeTable(table, next);
}

function tableSizes(): ResizeObserver | null {
  if (typeof ResizeObserver === "undefined") return null;
  if (sizes && sizesOf === ResizeObserver) return sizes;
  sizes?.disconnect();
  sizesOf = ResizeObserver;
  sizes = new ResizeObserver((entries) => {
    // Told nothing, look at them all (the other shared observers do the same).
    const resized = new Set<WatchedTable>(entries.length === 0 ? watched.values() : []);
    for (const entry of entries) {
      const table = watched.get(entry.target);
      if (table) resized.add(table);
    }
    measureTables(resized);
  });
  for (const el of watched.keys()) sizes.observe(el);
  return sizes;
}

/**
 * Keeps a table's standing columns, fade and scrollbar in step with its size and its scroll. The observer says the
 * first size too, once the browser laid the page out and before it paints: asking for it as each table mounts laid the
 * whole conversation out once per table, every time a kept conversation came back on screen. A table in a row off
 * screen (`content-visibility`) is measured when its row is drawn, and one that fits is never written on. The look is
 * written on the elements, not through React: it changes nothing else.
 */
function watchTable(box: HTMLElement, scroller: HTMLElement, stick: number): () => void {
  const standing = Array.from(scroller.querySelectorAll<HTMLElement>("thead th")).slice(0, stick);
  // A conversation back on screen finds what was written before it left, or the look of other columns: written over.
  const table: WatchedTable = { box, scroller, standing, look: lookOn(box, scroller) };
  const measure = () => measureTables([table]);
  const observer = tableSizes();
  const parts = [scroller, ...scroller.querySelectorAll(":scope > table"), ...standing];
  if (observer)
    for (const el of parts) {
      watched.set(el, table);
      observer.observe(el);
    }
  else measure();
  scroller.addEventListener("scroll", measure, { passive: true });
  return () => {
    for (const el of parts) {
      if (watched.get(el) === table) watched.delete(el);
      observer?.unobserve(el);
    }
    scroller.removeEventListener("scroll", measure);
  };
}

/** The look a table's elements hold already. */
const lookOn = (box: HTMLElement, scroller: HTMLElement): TableLook => ({
  more: box.dataset.more as TableLook["more"],
  first: Number.parseFloat(scroller.style.getPropertyValue("--table-card-stick")) || 0,
  standing: Number.parseFloat(scroller.style.scrollPaddingLeft) || 0,
  bar: Number.parseFloat(box.style.getPropertyValue("--table-card-bar")) || 0,
});

/**
 * The table inside its box, in the card and in full screen alike: it scrolls sideways under its standing columns
 * (`position: sticky`, measured so the second stands at the first's width and a column snaps in right after them),
 * with a hairline on their edge while columns pass under them and a fade on the side that still hides some
 * (`data-more`, from `watchTable`). The fade is drawn over the table in the card's color, not a mask: a mask
 * would fade the standing column too.
 */
function TableScroll({
  header,
  rows,
  align,
  kinds,
  inline,
}: {
  header: string[];
  rows: string[][];
  align: TableAlign[];
  kinds: TableColumnKind[];
  inline: TableInline;
}) {
  const box = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  // A column that only counts the rows says nothing alone: the column after it stands with it. One column, or two
  // with the count, have nothing to pass under them.
  const stick = header.length > 2 && kinds[0] === "index" ? 2 : header.length > 1 ? 1 : 0;
  useLayoutEffect(
    () => (box.current && scroller.current ? watchTable(box.current, scroller.current, stick) : undefined),
    [stick],
  );

  const cell = (j: number) => cx(j < stick && "table-card__stick", j === stick - 1 && "table-card__edge") || undefined;
  const side = (j: number) => (kinds[j] === "index" ? "right" : align[j]);

  return (
    <div ref={box} className="table-card__body">
      <div ref={scroller} className="table-card__scroll">
        <table>
          <thead>
            <tr>
              {header.map((h, j) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: static table
                <th key={j} className={cell(j)} data-kind={kinds[j]} style={{ textAlign: side(j) }}>
                  {inline(h, `h${j}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: static table
              <tr key={i}>
                {header.map((_, j) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: static table
                  <td key={j} className={cell(j)} data-kind={kinds[j]} style={{ textAlign: side(j) }}>
                    {kinds[j] === "link" ? (
                      <LinkCell raw={r[j] ?? ""} inline={inline} k={`${i}-${j}`} />
                    ) : (
                      inline(r[j] ?? "", `${i}-${j}`)
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="table-card__fade" aria-hidden="true" />
    </div>
  );
}

const LINK = /^\[([^\]]+)\]\(([^)\s]+)\)$/;
const ADDRESS = /^<?(https?:\/\/[^\s<>]+)>?$/i;
/** Words that are an address themselves ("https://…", "www.…"): the cell shows the site's name instead. */
const ADDRESS_WORDS = /^(https?:\/\/|www\.)/i;

/** A cell that is nothing but a link: its address and the words written for it (the address itself when bare). */
function cellLink(raw: string): { href: string; words: string } | null {
  const cell = raw.trim();
  const link = cell.match(LINK);
  if (link) return { href: link[2] ?? "", words: link[1] ?? "" };
  const bare = cell.match(ADDRESS);
  return bare ? { href: bare[1] ?? "", words: bare[1] ?? "" } : null;
}

/** A cell as Copy takes it: its words without marks; a bare address stays whole, it is what a sheet needs. */
function copiedCell(raw: string): string {
  const link = cellLink(raw);
  return link && link.words === link.href ? link.href : plainInline(raw.trim());
}

/**
 * A cell of a links column (`link`): an address shows as its site's icon and name ("shop.example.com", without
 * "https://", "www." or the path), a link with words of its own as those words, on one line that ends in "…" when it
 * is long; it opens the whole address, which its tip shows. A link to a message or a file here, or a known service's
 * address (a pull request, a document), keeps its pill, which says more than a site's name; any other cell shows as
 * written.
 */
function LinkCell({ raw, inline, k }: { raw: string; inline: TableInline; k: string }) {
  const link = cellLink(raw);
  const site = link ? linkSite(link.href) : null;
  if (!link || !site) return <>{inline(raw, k)}</>;
  const bare = link.words === link.href || ADDRESS_WORDS.test(link.words.trim());
  const here = [window.location.origin];
  if (parseMessageLink(link.href, here) || parseFileLink(link.href, here) || (bare && linkPill(link.href)))
    return <>{inline(link.words === link.href ? link.href : raw, k)}</>;
  const words = (
    <>
      <SiteIcon host={new URL(link.href).host.toLowerCase()} />
      <span className="table-card__site">{bare ? site : plainInline(link.words)}</span>
    </>
  );
  const own = inAppPath(link.href, ownOrigins());
  return own ? (
    <AppLink path={own} className="table-card__link" title={link.href}>
      {words}
    </AppLink>
  ) : (
    <a href={link.href} target="_blank" rel="noopener noreferrer" className="table-card__link" title={link.href}>
      {words}
    </a>
  );
}
