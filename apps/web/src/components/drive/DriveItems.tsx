import type { Artifact } from "@agenteschat/client";
import { isLiveFileKind } from "@agenteschat/client";
import type { DriveDrag } from "@agenteschat/client/lib/drive";
import { keepWhole, relativeTime } from "@agenteschat/client/lib/format";
import { Button, Checkbox, cx, Icon, MoreMenu } from "@agenteschat/ui";
import { type MouseEvent, memo } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "@/components/AgentAvatar";
import type { ArtifactMenuOptions } from "@/components/artifacts/ArtifactActions";
import { itemIcon } from "@/components/artifacts/kind-mark";
import { useAuthorName, useWhoSees } from "@/components/artifacts/viewer-context";
import { MenuEntries } from "@/components/DesktopMenus";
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
  /** A file's actions and its share dialog, the page's own: one of each for every item. */
  entries: (a: Artifact, options: ArtifactMenuOptions) => MenuEntry[];
  onShare: (a: Artifact) => void;
  /** "Renomear" and "Mover para", and dragging it into a folder: absent for who can't arrange the Drive. */
  onRename?: (a: Artifact) => void;
  onMove?: (a: Artifact) => void;
  /** What dragging it carries: the selection when it is in it, else itself. */
  dragging?: (a: Artifact) => DriveDrag;
  /** The selection's menu when it is part of one (null: its own). */
  selectionMenu?: (kind: "folder" | "file", id: string) => MenuEntry[] | null;
}

/**
 * A grid card: the real preview, the kind (and version, but for a live file, whose versions are checkpoints behind it:
 * ADR 0196 §7) on glass, the title,
 * who made it, where and when; a private file, who sees it under them. The title's button stretches over the card;
 * the checkbox and who sees it sit above it. Far from the screen it waits for its picture, its maker's face and its
 * kind's icon.
 */
export const DriveCard = memo(function DriveCard({
  artifact: a,
  selected,
  where,
  first,
  onPick,
  onToggle,
  onOpen,
  onDelete,
  entries,
  onShare,
  onRename,
  onMove,
  dragging,
  selectionMenu,
}: ItemProps) {
  const { t, i18n } = useTranslation();
  const authorName = useAuthorName();
  const name = authorName(a.createdBy);
  const who = useWhoSees()(a);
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
      <span className="drive-card__kind">
        {near && <Icon name={itemIcon(a)} size={14} />}
        <span>
          {t(`artifacts.kind.${a.kind}`)}
          {a.version > 1 && !isLiveFileKind(a.kind) && ` · ${t("artifacts.version", { version: a.version })}`}
        </span>
      </span>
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
          {near && <ActorAvatar size="xs" actor={a.createdBy} name={name} />}
          <span className="drive-card__name">{name}</span>
          {!who && <span className="drive-card__where">{where}</span>}
          <time className="drive-card__when tabular" dateTime={a.updatedAt}>
            {relativeTime(t, i18n.language, a.updatedAt)}
          </time>
        </span>
        {/* A private file: who sees it, on a line of its own so it stays whole, in its where's place. */}
        {who && <WhoSees who={who} className="drive-card__who" onShare={() => onShare(a)} />}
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

/** Who sees a private file, after a lock (`whoSees`): a press opens Compartilhar, where that changes. */
function WhoSees({ who, className, onShare }: { who: string; className: string; onShare: () => void }) {
  const { t } = useTranslation();
  return (
    <Button
      variant="link"
      icon="lock"
      wrap
      className={cx("ac-link--muted ac-iconline drive-who", className)}
      aria-haspopup="dialog"
      title={t("share.button")}
      onClick={onShare}
    >
      <span className="drive-who__words">{who}</span>
    </Button>
  );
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
  onShare,
  onRename,
  onMove,
  dragging,
  selectionMenu,
}: ItemProps) {
  const { t, i18n } = useTranslation();
  const authorName = useAuthorName();
  const name = authorName(a.createdBy);
  const who = useWhoSees()(a);
  const when = relativeTime(t, i18n.language, a.updatedAt);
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
              {/* Where the Where column folds away, who sees a private file stays on this line. */}
              {who && (
                <span className="drive-row__seen">
                  {" · "}
                  <span>{who}</span>
                </span>
              )}
              <span className="drive-row__mobile">
                {(who ? [when] : [name, when]).map((fact) => ` · ${keepWhole(fact)}`).join("")}
              </span>
            </span>
          </span>
        </span>
      </span>
      <span className="drive-row__who">
        {near && <ActorAvatar size="xs" actor={a.createdBy} name={name} />}
        <span>{name}</span>
      </span>
      {who ? (
        <WhoSees who={who} className="drive-row__where" onShare={() => onShare(a)} />
      ) : (
        <span className="drive-row__where">
          <span className="drive-row__clamp" title={where}>
            {where}
          </span>
        </span>
      )}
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
