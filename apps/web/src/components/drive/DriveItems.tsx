import type { Artifact } from "@agenteschat/client";
import { isLiveFileKind } from "@agenteschat/client";
import type { DriveDrag } from "@agenteschat/client/lib/drive";
import { keepWhole } from "@agenteschat/client/lib/format";
import { Checkbox, cx, Icon, MoreMenu } from "@agenteschat/ui";
import { type MouseEvent, memo } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "@/components/AgentAvatar";
import type { ArtifactMenuOptions } from "@/components/artifacts/ArtifactActions";
import { itemIcon } from "@/components/artifacts/kind-mark";
import { FileLock, useAuthorName, useWhoSees } from "@/components/artifacts/viewer-context";
import { MenuEntries } from "@/components/DesktopMenus";
import { useAgo } from "@/hooks/useAgo";
import { useNearRow } from "@/hooks/useNearRow";
import type { MenuEntry } from "@/lib/context-menu";
import { entityMenu } from "@/lib/entity-menu";
import { dragOut } from "./DriveFolders";
import { DrivePreview } from "./DrivePreview";

/** Shift on a checkbox picks the range from the last pick, as Shift on a title does. */
const shiftRange = (e: MouseEvent<HTMLButtonElement>, a: Artifact, onPick: ItemProps["onPick"]) => {
  if (!e.shiftKey) return;
  e.preventDefault();
  onPick(a, e);
};

export interface ItemProps {
  artifact: Artifact;
  selected: boolean;
  /** Where it came from: "#eng", "DM com Theo", "sem canal". */
  where: string;
  /** One of those the page opens on: whole from the start (`useNearRow`). */
  first: boolean;
  /** A click: the file opens, or selection with Shift / ⌘ / while selecting. Shift on a checkbox comes here too. */
  onPick: (a: Artifact, e: MouseEvent) => void;
  onToggle: (a: Artifact) => void;
  /** The viewer, from the menu's "Abrir". */
  onOpen: (a: Artifact) => void;
  onDelete: (a: Artifact) => void;
  /** A file's actions, the page's own: one of them for every item. */
  entries: (a: Artifact, options: ArtifactMenuOptions) => MenuEntry[];
  /** "Renomear" and "Mover para", and dragging it into a folder: absent for who can't arrange the Drive. */
  onRename?: (a: Artifact) => void;
  onMove?: (a: Artifact) => void;
  /** What dragging it carries: the selection when it is in it, else itself. */
  dragging?: (a: Artifact) => DriveDrag;
  /** The selection's menu when it is part of one (null: its own). */
  selectionMenu?: (kind: "folder" | "file", id: string) => MenuEntry[] | null;
}

/**
 * A grid card: the real preview (it shows the kind), the title, who made it and when; a private file, a lock whose
 * hint says who sees it. The title's button stretches over the card; the checkbox and the lock sit above it. Far from
 * the screen it waits for its picture.
 */
export const DriveCard = memo(function DriveCard({
  artifact: a,
  selected,
  first,
  onPick,
  onToggle,
  onOpen,
  onDelete,
  entries,
  onRename,
  onMove,
  dragging,
  selectionMenu,
}: ItemProps) {
  const { t } = useTranslation();
  const authorName = useAuthorName();
  const name = authorName(a.createdBy);
  const when = useAgo()(a.updatedAt);
  const { ref, near } = useNearRow(first);
  const menu = itemMenu(a, entries, { onOpen, onDelete, onRename, onMove }, selectionMenu);
  return (
    <article
      ref={ref}
      className={cx("drive-card", selected && "drive-card--selected")}
      data-kind={a.kind}
      {...menu}
      {...(dragging ? dragOut(() => dragging(a)) : {})}
    >
      {near ? (
        <DrivePreview artifact={a} player />
      ) : (
        <div className="drive-pv drive-pv--md drive-pv--loading" data-kind={a.kind} aria-hidden="true" />
      )}
      <div className="drive-card__body">
        <button
          type="button"
          className="drive-card__title drive-hit"
          // A live file opens its own page, the rest the viewer (a dialog).
          aria-haspopup={isLiveFileKind(a.kind) ? undefined : "dialog"}
          onClick={(e) => onPick(a, e)}
        >
          {a.title}
        </button>
        <span className="drive-card__meta">
          <span className="drive-card__name">{name}</span>
          <FileLock artifact={a} centred className="drive-who" />
          <time className="drive-card__when tabular" dateTime={a.updatedAt}>
            {when}
          </time>
        </span>
      </div>
      <Checkbox
        className="drive-check"
        checked={selected}
        onCheckedChange={() => onToggle(a)}
        onClick={(e) => shiftRange(e, a, onPick)}
        aria-label={t("drive.select", { title: a.title })}
      />
    </article>
  );
});

/** A card's or row's right click and menu key: the same actions as its "…", with open and download first. */
const itemMenu = (
  a: Artifact,
  entries: ItemProps["entries"],
  handlers: Pick<ItemProps, "onOpen" | "onRename" | "onMove" | "onDelete">,
  selectionMenu: ItemProps["selectionMenu"],
) =>
  entityMenu(
    () =>
      selectionMenu?.("file", a.id) ?? [
        { kind: "header", label: a.title },
        ...entries(a, { ...menuOptions(a, handlers), download: true }),
      ],
  );

/** The entries of an open "…": built when it opens, not with every row. */
function LateEntries({ build }: { build: () => MenuEntry[] }) {
  return <MenuEntries entries={build()} />;
}

/** The item's handlers as the file menu takes them. */
const menuOptions = (a: Artifact, h: Pick<ItemProps, "onOpen" | "onRename" | "onMove" | "onDelete">) => ({
  onOpen: () => h.onOpen(a),
  onDelete: () => h.onDelete(a),
  ...(h.onRename ? { onRename: () => h.onRename?.(a) } : {}),
  ...(h.onMove ? { onMove: () => h.onMove?.(a) } : {}),
});

/** A list row: checkbox, the kind's icon and the title (a folder row's columns), who, where, when, "…". Far from the screen
 * it waits for what decorates it and for its "…". */
export const DriveRow = memo(function DriveRow({
  artifact: a,
  selected,
  where,
  first,
  onPick,
  onToggle,
  onOpen,
  onDelete,
  entries,
  onRename,
  onMove,
  dragging,
  selectionMenu,
}: ItemProps) {
  const { t } = useTranslation();
  const authorName = useAuthorName();
  const name = authorName(a.createdBy);
  const who = useWhoSees()(a);
  const when = useAgo()(a.updatedAt);
  const { ref, near } = useNearRow(first);
  const menu = itemMenu(a, entries, { onOpen, onDelete, onRename, onMove }, selectionMenu);
  return (
    <li
      ref={ref}
      className={cx("drive-row", selected && "drive-row--selected")}
      data-kind={a.kind}
      {...menu}
      {...(dragging ? dragOut(() => dragging(a)) : {})}
    >
      <Checkbox
        className="drive-check"
        checked={selected}
        onCheckedChange={() => onToggle(a)}
        onClick={(e) => shiftRange(e, a, onPick)}
        aria-label={t("drive.select", { title: a.title })}
      />
      <span className="drive-row__name ac-iconline">
        <span className="drive-row__icon" aria-hidden="true">
          {near && <Icon name={itemIcon(a)} size={20} />}
        </span>
        <span className="drive-row__text">
          <button
            type="button"
            className="drive-row__title drive-hit"
            aria-haspopup={isLiveFileKind(a.kind) ? undefined : "dialog"}
            onClick={(e) => onPick(a, e)}
          >
            {a.title}
          </button>
          <span className="drive-row__sub">
            <span className="drive-row__subtext">
              {keepWhole(t(`artifacts.kind.${a.kind}`))}
              {a.version > 1 &&
                !isLiveFileKind(a.kind) &&
                ` · ${keepWhole(t("artifacts.version", { version: a.version }))}`}
              <span className="drive-row__mobile">{[name, when].map((fact) => ` · ${keepWhole(fact)}`).join("")}</span>
              {/* Where the Where column folds away, the lock stays on this line. */}
              {who && (
                <span className="drive-row__seen">
                  <FileLock artifact={a} className="drive-who" />
                </span>
              )}
            </span>
          </span>
        </span>
      </span>
      <span className="drive-row__who">
        {near && <ActorAvatar size="xs" actor={a.createdBy} name={name} />}
        <span>{name}</span>
      </span>
      <span className="drive-row__where">
        {who ? (
          <FileLock artifact={a} className="drive-who" />
        ) : (
          <span className="drive-row__clamp" title={where}>
            {where}
          </span>
        )}
      </span>
      <time className="drive-row__when tabular" dateTime={a.updatedAt}>
        {when}
      </time>
      <span className="drive-row__more">
        {near && (
          <MoreMenu label={t("artifacts.more", { title: a.title })} title={t("artifacts.moreShort")}>
            <LateEntries build={() => entries(a, menuOptions(a, { onOpen, onDelete, onRename, onMove }))} />
          </MoreMenu>
        )}
      </span>
    </li>
  );
});
