import type { ArtifactContent, ArtifactDiffFile } from "@agenteschat/client";
import { type PatchLine, parsePatch, type SideRow, sideBySide, sortRows } from "@agenteschat/client/lib/artifacts";
import { can } from "@agenteschat/client/lib/permissions";
import { Button, CloseButton, Icon, Input, Segmented } from "@agenteschat/ui";
import { memo, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChoicesCard } from "@/components/blocks/ChoicesCard";
import { LiveBlock } from "@/components/blocks/LiveBlock";
import { PollCard } from "@/components/blocks/PollCard";
import { SpecBlock } from "@/components/blocks/SpecBlock";
import { useEditAs } from "@/components/live/office/OfficePreview";
import { useOrg } from "@/components/org-context";
import { useDrawnInTurn } from "@/hooks/useDrawnInTurn";
import { FileSummary, FileView } from "./FileView";
import { PageView } from "./HtmlFrame";
import { piecesOf, useInPieces, usePieceHeight } from "./in-pieces";
import { MermaidOrCode } from "./Mermaid";

/** Read-only view of one artifact version, per kind. `source`: which artifact and version (uploaded files load from it). */
export function ArtifactContentView({
  content,
  title,
  source,
  onSwipe,
}: {
  content: ArtifactContent;
  title: string;
  source?: { id: string; version: number; agentId?: string };
  /** A picture: a finger's sideways swipe moves to the next or previous one. */
  onSwipe?: ((dir: 1 | -1) => void) | undefined;
}) {
  switch (content.kind) {
    // A live file, a document included (ADR 0200), opens on its own page, never here.
    case "document":
    case "spreadsheet":
    case "slides":
    case "canvas":
      return null;
    case "table":
      return <TableView columns={content.columns} rows={content.rows} editAs={source?.id} />;
    case "diff":
      return <DiffView files={content.files} />;
    case "diagram":
      // Same card as a ```mermaid fence in Markdown: drawn by itself where the frame runs apart from the page, code with
      // "Show diagram" (and Copy) where it shares the thread, so opening a big diagram can't freeze the tab there.
      return <MermaidOrCode text={content.mermaid} />;
    case "html":
      return <PageView html={content.html} title={title} />;
    case "block":
      if (!source) return null;
      return content.spec ? (
        <SpecBlock id={source.id} version={source.version} spec={content.spec} agentId={source.agentId ?? ""} big />
      ) : (
        <LiveBlock
          id={source.id}
          version={source.version}
          title={title}
          html={content.html ?? ""}
          agentId={source.agentId ?? ""}
          big
        />
      );
    case "poll":
      return source ? <PollCard id={source.id} version={source.version} /> : null;
    case "choices":
      return source ? <ChoicesCard id={source.id} version={source.version} /> : null;
    case "file":
      return source ? (
        <FileView content={content} artifactId={source.id} version={source.version} title={title} onSwipe={onSwipe} />
      ) : (
        <FileSummary content={content} />
      );
  }
}

/** An old table, sortable by column. `editAs`: the file's id, for "Editar como planilha" (a live copy beside it). */
export function TableView({ columns, rows, editAs }: { columns: string[]; rows: string[][]; editAs?: string }) {
  const { t, i18n } = useTranslation();
  const [sort, setSort] = useState<{ col: number; dir: "asc" | "desc" } | null>(null);
  const shown = useMemo(
    () => (sort ? sortRows(rows, sort.col, sort.dir, i18n.language) : rows),
    [rows, sort, i18n.language],
  );
  return (
    <>
      {editAs && <TableEditAs artifactId={editAs} />}
      <div className="artifact-table">
        <table>
          <thead>
            <tr>
              {columns.map((c, i) => {
                const active = sort?.col === i;
                return (
                  <th
                    // biome-ignore lint/suspicious/noArrayIndexKey: columns can repeat; position is the identity
                    key={i}
                    scope="col"
                    aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
                  >
                    <button
                      type="button"
                      className="artifact-table__sort"
                      aria-label={t("artifacts.sortBy", { column: c })}
                      onClick={() =>
                        setSort((s) =>
                          s?.col === i ? { col: i, dir: s.dir === "asc" ? "desc" : "asc" } : { col: i, dir: "asc" },
                        )
                      }
                    >
                      <span>{c}</span>
                      {active && (
                        <Icon
                          name="chevronDown"
                          size={16}
                          style={sort.dir === "asc" ? { transform: "rotate(180deg)" } : undefined}
                        />
                      )}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {shown.map((r, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id
              <tr key={i}>
                {columns.map((_, j) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: cells by column
                  <td key={j}>{r[j] ?? ""}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** "Tabela · Editar como planilha" over an old table, for whoever may make files. */
function TableEditAs({ artifactId }: { artifactId: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const editAs = useEditAs();
  if (!can(org, "upload_files")) return null;
  return (
    <div className="artifact-table__bar">
      <span className="artifact-table__kind">
        <Icon name="spreadsheet" size={16} />
        <span>{t("artifacts.kind.table")}</span>
      </span>
      <Button size="sm" loading={editAs.pending} onClick={() => editAs.edit(artifactId)}>
        {t("live.office.editAs.workbook")}
      </Button>
    </div>
  );
}

/** Lines of a diff drawn together: more than a screen shows. Smaller pieces cost the browser more in all. */
const PIECE = 120;

/** A file of a diff, read: its counts and its lines, as each view draws them, in pieces. */
function readFile(file: ArtifactDiffFile, mode: "unified" | "split") {
  const lines = parsePatch(file.patch);
  const count = (kind: PatchLine["kind"]) => lines.reduce((n, l) => (l.kind === kind ? n + 1 : n), 0);
  return {
    path: file.path,
    counts: { added: count("add"), removed: count("del") },
    pieces:
      mode === "unified"
        ? piecesOf(lines, PIECE).map((list) => ({ mode, lines: list }) as const)
        : piecesOf(sideBySide(lines), PIECE).map((list) => ({ mode, rows: list }) as const),
  };
}
type ReadFile = ReturnType<typeof readFile>;

/**
 * The turn each file's pieces come in: together up to `PIECE` lines, across files, so a short diff is all in the first.
 * A file with no line of its own comes with what is before it, for its head.
 */
function turnsOf(files: ReadFile[]) {
  let turn = 0;
  let held = 0;
  const turns = files.map((f) => {
    if (!f.pieces.length) return [turn];
    return f.pieces.map((p) => {
      const size = p.mode === "unified" ? p.lines.length : p.rows.length;
      if (held && held + size > PIECE) {
        turn++;
        held = 0;
      }
      held += size;
      return turn;
    });
  });
  return { turns, total: turn + 1 };
}

/**
 * The diff of one or more files. Its own switch (unified or side by side) unless the page that shows it keeps it in
 * its own head (`mode`); `heads: false` leaves out each file's line (a page already naming its one file). A long one
 * comes in by pieces, from the top (`useInPieces`).
 */
export function DiffView({
  files,
  mode: shownMode,
  heads = true,
}: {
  files: ArtifactDiffFile[];
  mode?: "unified" | "split";
  heads?: boolean;
}) {
  const { t } = useTranslation();
  const [ownMode, setMode] = useState<"unified" | "split">("unified");
  const mode = shownMode ?? ownMode;
  const { read, turns, total } = useMemo(() => {
    const read = files.map((f) => readFile(f, mode));
    return { read, ...turnsOf(read) };
  }, [files, mode]);
  const box = useRef<HTMLDivElement>(null);
  const { drawn, laying } = useInPieces(total, mode, box);
  useDrawnInTurn(box, ".artifact-lines");
  return (
    <div className="stack-4" style={{ gap: 16 }} ref={box}>
      {/* One view of the diff at a time: the app's switch for that. */}
      {!shownMode && (
        <Segmented
          size="sm"
          className="artifact-diff__mode"
          label={t("artifacts.diffView")}
          value={mode}
          onValueChange={setMode}
          options={(["unified", "split"] as const).map((m) => ({ value: m, label: t(`artifacts.${m}`) }))}
        />
      )}
      {read.map((f, i) => {
        const own = turns[i] ?? [];
        return (own[0] ?? 0) < drawn ? (
          <FileDiff
            key={f.path}
            file={f}
            mode={mode}
            head={heads}
            turns={own}
            // Only of its own turns, so a file whose turn it isn't stays as it is.
            drawn={Math.min(drawn, (own.at(-1) ?? 0) + 1)}
            laying={own.includes(laying) ? laying : -1}
            whole={total === 1}
          />
        ) : null;
      })}
    </div>
  );
}

const FileDiff = memo(function FileDiff({
  file,
  mode,
  head,
  turns,
  drawn,
  laying,
  whole,
}: {
  file: ReadFile;
  mode: "unified" | "split";
  head: boolean;
  /** The turn each of its pieces comes in, how many turns have come, and the one being measured now (-1: none here). */
  turns: number[];
  drawn: number;
  laying: number;
  /** The diff is short: every line at once, with no pieces. */
  whole: boolean;
}) {
  const { t } = useTranslation();
  const { counts, pieces } = file;
  return (
    <section className="artifact-file" aria-label={t("artifacts.fileDiff", { path: file.path })}>
      {head && (
        <header className="artifact-file__head">
          <code>{file.path}</code>
          <span className="small muted tabular" title={t("artifacts.countsLabel", counts)}>
            {t("artifacts.counts", counts)}
          </span>
        </header>
      )}
      <div className={`ac-diff ac-diff--code${mode === "split" ? " artifact-split" : ""}`} data-mode={mode}>
        {pieces.map((piece, i) =>
          (turns[i] ?? 0) < drawn ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: order is the identity
            <Piece key={i} piece={piece} alone={whole} laying={turns[i] === laying} />
          ) : null,
        )}
      </div>
    </section>
  );
});

/**
 * A piece of a file's lines, the lines alone (`alone`) in a short diff. The browser skips it while out of sight, but
 * for its turn to be laid out (`laying`, layout.css).
 */
const Piece = memo(function Piece({
  piece,
  alone,
  laying,
}: {
  piece: ReadFile["pieces"][number];
  alone: boolean;
  laying: boolean;
}) {
  const box = usePieceHeight(laying);
  const lines = piece.mode === "unified" ? <UnifiedLines lines={piece.lines} /> : <SplitLines rows={piece.rows} />;
  if (alone) return lines;
  return (
    <div ref={box} className="artifact-lines" data-laying={laying ? "" : undefined}>
      {lines}
    </div>
  );
});

/** What a line's color says, in words. */
function ChangeWord({ kind }: { kind: string }) {
  const { t } = useTranslation();
  return <span className="ac-visually-hidden">{kind === "add" ? t("artifacts.added") : t("artifacts.removed")}</span>;
}
const changed = (kind: string) => kind === "add" || kind === "del";

const UnifiedLines = memo(function UnifiedLines({ lines }: { lines: PatchLine[] }) {
  return lines.map((l, i) => (
    <div
      // biome-ignore lint/suspicious/noArrayIndexKey: order is the identity
      key={i}
      className={`ac-diff__line${l.kind === "same" ? "" : l.kind === "hunk" ? " ac-diff__line--gap" : ` ac-diff__line--${l.kind}`}`}
    >
      <span className="artifact-ln" aria-hidden="true">
        {l.old ?? ""}
      </span>
      <span className="artifact-ln" aria-hidden="true">
        {l.new ?? ""}
      </span>
      <span className="ac-diff__mark" aria-hidden="true">
        {l.kind === "add" ? "+" : l.kind === "del" ? "−" : ""}
      </span>
      <span className="ac-diff__text">
        {changed(l.kind) && <ChangeWord kind={l.kind} />}
        {l.text}
      </span>
    </div>
  ));
});

const SplitLines = memo(function SplitLines({ rows }: { rows: SideRow[] }) {
  return rows.map((row, i) =>
    row.hunk !== undefined ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: order is the identity
      <div key={i} className="ac-diff__line ac-diff__line--gap artifact-split__hunk">
        <span className="ac-diff__text">{row.hunk}</span>
      </div>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: order is the identity
      <div key={i} className="artifact-split__row">
        {[row.left, row.right].map((cell, side) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: two fixed sides
            key={side}
            className={`ac-diff__line${!cell ? " artifact-split__empty" : cell.kind === "same" ? "" : ` ac-diff__line--${cell.kind}`}`}
          >
            <span className="artifact-ln" aria-hidden="true">
              {cell?.n ?? ""}
            </span>
            <span className="ac-diff__mark" aria-hidden="true">
              {cell?.kind === "add" ? "+" : cell?.kind === "del" ? "−" : ""}
            </span>
            <span className="ac-diff__text">
              {cell && changed(cell.kind) && <ChangeWord kind={cell.kind} />}
              {cell?.text}
            </span>
          </div>
        ))}
      </div>
    ),
  );
});

/** Editable table (new version on save). */
export function TableEditor({
  columns,
  rows,
  onChange,
}: {
  columns: string[];
  rows: string[][];
  onChange: (rows: string[][]) => void;
}) {
  const { t } = useTranslation();
  const setCell = (r: number, c: number, v: string) =>
    onChange(rows.map((row, i) => (i === r ? columns.map((_, j) => (j === c ? v : (row[j] ?? ""))) : row)));
  return (
    <div className="stack-4" style={{ gap: 8 }}>
      <div className="artifact-table artifact-table--edit">
        <table>
          <thead>
            <tr>
              {columns.map((c, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: position is the identity
                <th key={i} scope="col">
                  {c}
                </th>
              ))}
              <td />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id
              <tr key={i}>
                {columns.map((c, j) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: cells by column
                  <td key={j}>
                    <Input
                      value={r[j] ?? ""}
                      aria-label={t("artifacts.cell", { column: c, n: i + 1 })}
                      onChange={(e) => setCell(i, j, e.target.value)}
                    />
                  </td>
                ))}
                <td>
                  <CloseButton
                    label={t("artifacts.removeRow", { n: i + 1 })}
                    onClick={() => onChange(rows.filter((_, x) => x !== i))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row">
        <Button size="sm" icon="plus" onClick={() => onChange([...rows, columns.map(() => "")])}>
          {t("artifacts.addRow")}
        </Button>
      </div>
    </div>
  );
}
