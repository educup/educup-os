import type { SidebarBlock, SidebarItem, SidebarItems, SidebarPlace, SidebarToolsMode } from "@agenteschat/client";
import {
  useAuthConfig,
  useOverview,
  useSetSidebarItem,
  useSetSidebarToolOrder,
  useSetSidebarView,
  useSidebarItems,
  useSidebarToolOrder,
  useSidebarView,
} from "@agenteschat/client";
import {
  moveSection,
  moveShownTool,
  offeredTools,
  placeTool,
  SIDEBAR_COUNTED,
  sameOrder,
  sidebarItemOrder,
  sidebarPlace,
  sidebarSections,
} from "@agenteschat/client/lib/sidebar-items";
import {
  blocksOf,
  moveBlock,
  SIDEBAR_BLOCKS,
  SIDEBAR_TOOLS_MODES,
  toolsModeOf,
} from "@agenteschat/client/lib/sidebar-view";
import { appsTitle } from "@agenteschat/client/lib/studio-link";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  GroupHeading,
  Icon,
  type IconName,
  Segmented,
  type SegmentedOption,
} from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import {
  type AnchorHTMLAttributes,
  cloneElement,
  type DragEvent,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useDirectory } from "@/hooks/useDirectory";
import { useSidebarFavorites } from "@/hooks/useSidebarPins";
import { moveStep } from "@/lib/keys";
import { AgentAvatar } from "./AgentAvatar";
import { AppStoreLink } from "./app-store-context";
import { useOrg } from "./org-context";
import { sectionName, useSectionOrder } from "./SidebarOrder";

export const toolName = (t: TFunction, id: SidebarItem) =>
  id === "apps" ? appsTitle : id === "support" ? t("supportInbox.title") : t(`shell.${id}`);

export function useOfferedTools(orgId: string, order: readonly SidebarItem[], items?: SidebarItems) {
  const overview = useOverview(orgId).data;
  const apps = useAuthConfig().data?.workspaceApps;
  return offeredTools(order, overview?.code, items).filter((id) =>
    id === "support" ? overview?.support : id === "apps" ? apps : true,
  );
}

/**
 * The tools at the top of the sidebar: the page each opens and its icon. The app store has no page: it opens over the
 * page it is on (`ToolLink`).
 */
export const SIDEBAR_TOOLS = {
  // Início (ADR 0108): the person's own board.
  home: { to: "/org/$orgId/home", icon: "home" },
  // The inbox: what waits on me, what is new and what I decided, in one place.
  waiting: { to: "/org/$orgId/notifications", icon: "inbox" },
  support: { to: "/org/$orgId/support", icon: "headphones" },
  apps: { to: "/org/$orgId/apps", icon: "grid" },
  // The agents' directory: every agent, and the way to make one.
  agents: { to: "/org/$orgId/agents", icon: "agent" },
  threads: { to: "/org/$orgId/threads", icon: "thread" },
  issues: { to: "/org/$orgId/issues", icon: "issues" },
  missions: { to: "/org/$orgId/missions", icon: "flag" },
  wiki: { to: "/org/$orgId/wiki", icon: "book" },
  drive: { to: "/org/$orgId/drive", icon: "drive" },
  routines: { to: "/org/$orgId/routines", icon: "routines" },
  calendar: { to: "/org/$orgId/calendar", icon: "calendar" },
  team: { to: "/org/$orgId/team", icon: "members" },
  skills: { to: "/org/$orgId/skills", icon: "bolt" },
  dashboards: { to: "/org/$orgId/dashboards", icon: "chart" },
  taskManager: { to: "/org/$orgId/task-manager", icon: "stageProgress" },
  code: { to: "/org/$orgId/code", icon: "code" },
  // The app store (ADR 0016 addendum of 2026-12-13): three apps and a plus, not a plug.
  appStore: { to: null, icon: "apps" },
} as const satisfies Record<SidebarItem, { to: string | null; icon: IconName }>;

/**
 * A tool's link, wherever it shows (a row, a tile, a line in More): its page, or for the app store the page it is on
 * with the store open over it (`AppStoreLink`). Every other attribute goes on the link, so `ToolList` can make it
 * draggable.
 */
export function ToolLink({ id, ...rest }: { id: SidebarItem } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href">) {
  const { org } = useOrg();
  const to = SIDEBAR_TOOLS[id].to;
  return to === null ? <AppStoreLink {...rest} /> : <Link {...rest} to={to} params={{ orgId: org.id }} />;
}

/**
 * The person's order of the tools in this workspace (`…/me/sidebar/tools`), saved as `null` when it is the default of
 * the workspace's mode (`personal`, ADR 0159). `put(next, from)` keeps the focus on `from` (or, once it is disabled at
 * an end, its row's other arrow): React moves a row down by re-inserting its node, which blurs whatever was focused
 * inside it.
 */
function useToolOrder(orgId: string, personal = false) {
  const order = useSidebarToolOrder(orgId, personal);
  const save = useSetSidebarToolOrder(orgId, personal);
  const focused = useRef<HTMLElement | null>(null);
  const key = order.join();
  useLayoutEffect(() => {
    const el = focused.current;
    focused.current = null;
    if (!key || !el?.isConnected) return;
    (el.matches(":disabled")
      ? el.parentElement?.querySelector<HTMLElement>("[data-move]:not(:disabled)")
      : el
    )?.focus();
  }, [key]);
  const put = (next: SidebarItem[], from?: Element) => {
    if (sameOrder(next, order)) return;
    if (from instanceof HTMLElement) focused.current = from;
    save.mutate(sameOrder(next, sidebarItemOrder(personal)) ? null : next);
  };
  return { order, put };
}

const TOOL_DRAG = "application/x-agentes-tool";
const MOVE_KEYS = "Alt+Shift+ArrowUp Alt+Shift+ArrowDown";

/**
 * The tools shown in the sidebar's list, in the person's order: each dragged onto another goes before or after it,
 * and Alt+Shift+↑/↓ on a focused one moves it past its neighbour (the setup dialog's arrows do it too). The rows stay
 * the links `row` makes, so the browser's own menu on them is kept. Each shows its own grip on hover: the row is what
 * moves, so a mouse drags from anywhere on it and a click on the grip doesn't open the tool.
 */
export function ToolList({ items, row }: { items: SidebarItem[]; row: (id: SidebarItem) => ReactElement }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { order, put } = useToolOrder(org.id, isPersonal(org));
  const dragging = useRef<SidebarItem | null>(null);
  const [mark, setMark] = useState<{ id: SidebarItem; where: "before" | "after" } | null>(null);
  const shown = order.filter((id) => items.includes(id));
  const end = () => {
    dragging.current = null;
    setMark(null);
  };
  const primary = new Set<SidebarItem>(["home", "waiting", "support", "apps", "agents"]);
  const firstSecondary = shown.findIndex((id) => !primary.has(id));
  return shown.map((id, index) => {
    const link = row(id) as ReactElement<{ children?: ReactNode }>;
    return cloneElement(link as ReactElement<Record<string, unknown>>, {
      children: (
        <>
          {link.props.children}
          <span
            className="sidebar__tool-grip"
            aria-hidden="true"
            title={t("shell.sidebarSetup.moveTool", { name: toolName(t, id) })}
            onClick={(e) => e.preventDefault()}
          >
            <Icon name="grip" size={14} />
          </span>
        </>
      ),
      draggable: true,
      "data-workspace-start": index === firstSecondary && index > 0 ? "" : undefined,
      "aria-keyshortcuts": MOVE_KEYS,
      "data-drop": mark?.id === id ? mark.where : undefined,
      onKeyDown: (e: KeyboardEvent) => {
        const step = moveStep(e);
        if (!step) return;
        e.preventDefault();
        put(moveShownTool(order, shown, id, step), e.currentTarget);
      },
      onDragStart: (e: DragEvent) => {
        dragging.current = id;
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(TOOL_DRAG, id);
      },
      onDragOver: (e: DragEvent) => {
        const from = dragging.current;
        if (!from || from === id) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        const r = e.currentTarget.getBoundingClientRect();
        const where = e.clientY > r.top + r.height / 2 ? "after" : "before";
        if (mark?.id !== id || mark.where !== where) setMark({ id, where });
      },
      onDrop: (e: DragEvent) => {
        const from = dragging.current;
        const m = mark;
        end();
        if (!from || !m) return;
        e.preventDefault();
        put(placeTool(order, from, m.id, m.where));
      },
      onDragEnd: end,
    });
  });
}

/** A team's block as the panel's header names it (ADR 0310); the tools' own word in the dialog. */
const blockName = (t: TFunction, id: SidebarBlock) =>
  id === "tools"
    ? t("shell.sidebarSetup.tools")
    : id === "favorites"
      ? t("sidebarFavorites.title")
      : id === "channels"
        ? t("shell.channels")
        : id === "alerts"
          ? t("alerts.sidebar")
          : id === "dms"
            ? t("shell.directMessages")
            : t("shell.otherChannels");

/**
 * "Personalizar a barra lateral", from More: one line per tool and where it goes, Sempre, Em Mais or, for a tool with
 * a count, Quando tiver algo. A choice applies at once (no Save) and is kept on the server for this person in this
 * workspace, so their other devices and the desktop app show the same sidebar. What shows before any choice, and what
 * Reset to default goes back to, is the workspace's mode's (ADR 0159). On top, how the tools show (rows, tiles or a
 * block); under them, the order of a team's blocks (ADR 0310) or of a personal workspace's parts.
 */
export function SidebarSetupDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const personal = isPersonal(org);
  const { data: items, refetch } = useSidebarItems(org.id);
  const save = useSetSidebarItem(org.id, personal);
  const sections = useSectionOrder(org.id, personal);
  const tools = useToolOrder(org.id, personal);
  const view = useSidebarView(org.id);
  const setView = useSetSidebarView(org.id);
  const blocks = blocksOf(view);
  const putBlocks = (next: SidebarBlock[] | null) => setView((now) => ({ ...now, blocks: next }));
  // Code only where it has anything for me (ADR 0215 §12); the arrows move a tool past its shown neighbour. The inbox
  // is one of them, first by default (ADR 0310).
  const shown = useOfferedTools(org.id, tools.order, items);
  const { hidden, show } = useSidebarFavorites();
  const hiddenAgents = [...useDirectory(org.id).agentById.values()].filter((a) => hidden.has(a.id));
  // What another device changed since this one loaded shows as the dialog opens.
  useEffect(() => {
    if (open) void refetch();
  }, [open, refetch]);
  const options = (id: SidebarItem): SegmentedOption<SidebarPlace>[] => [
    { value: "always", label: t("shell.sidebarSetup.always") },
    { value: "more", label: t("shell.sidebarSetup.more") },
    ...(SIDEBAR_COUNTED.includes(id)
      ? [{ value: "auto" as const, label: t("shell.sidebarSetup.auto"), title: t("shell.sidebarSetup.autoHint") }]
      : []),
  ];
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={t("shell.customizeSidebar")}
      closeLabel={t("common.close")}
    >
      <DialogBody>
        <div className="sidebar-setup__group">
          <h3 className="sidebar-setup__heading">{t("shell.sidebarSetup.toolsMode")}</h3>
          <Segmented<SidebarToolsMode>
            block
            size="sm"
            label={t("shell.sidebarSetup.toolsMode")}
            value={toolsModeOf(view)}
            onValueChange={(toolsMode) => setView((now) => ({ ...now, toolsMode }))}
            options={SIDEBAR_TOOLS_MODES.map((mode) => ({
              value: mode,
              label: t(`shell.sidebarSetup.toolsModes.${mode}`),
              title: t(`shell.sidebarSetup.toolsModeHints.${mode}`),
            }))}
          />
          <p className="small muted sidebar-setup__hint">
            {t(`shell.sidebarSetup.toolsModeHints.${toolsModeOf(view)}`)}
          </p>
        </div>
        <ul className="sidebar-setup">
          {shown.map((id, i) => (
            <li key={id} className="sidebar-setup__row">
              <span className="sidebar-setup__icon" aria-hidden="true">
                <Icon name={SIDEBAR_TOOLS[id].icon} size={16} />
              </span>
              <span className="sidebar-setup__name">{toolName(t, id)}</span>
              <Segmented
                block
                size="sm"
                label={toolName(t, id)}
                value={sidebarPlace(items, id, personal)}
                onValueChange={(place) => save.mutate({ item: id, place })}
                options={options(id)}
              />
              <span className="sidebar-setup__moves">
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  icon="chevronUp"
                  aria-label={`${t("contextMenu.moveUp")}: ${toolName(t, id)}`}
                  data-move
                  disabled={i === 0}
                  onClick={(e) => tools.put(moveShownTool(tools.order, shown, id, -1), e.currentTarget)}
                />
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  icon="chevronDown"
                  aria-label={`${t("contextMenu.moveDown")}: ${toolName(t, id)}`}
                  data-move
                  disabled={i === shown.length - 1}
                  onClick={(e) => tools.put(moveShownTool(tools.order, shown, id, 1), e.currentTarget)}
                />
              </span>
            </li>
          ))}
        </ul>
        {/* The order under the tools: a team's blocks (ADR 0310) or a personal workspace's parts (ADR 0159). The arrows
            move one, the link puts them back. */}
        <div className="sidebar-setup__group">
          <div className="ac-field__label-row">
            <h3 className="sidebar-setup__heading">{t("shell.sidebarSetup.order")}</h3>
            <button
              type="button"
              className="ac-link ac-link--muted"
              disabled={
                personal ? sameOrder(sections.order, sidebarSections(personal)) : sameOrder(blocks, SIDEBAR_BLOCKS)
              }
              onClick={() => (personal ? sections.put([...sidebarSections(personal)]) : putBlocks(null))}
            >
              {t("contextMenu.restoreOrder")}
            </button>
          </div>
          <p className="small muted sidebar-setup__hint">
            {t(personal ? "shell.sidebarSetup.orderHint" : "shell.sidebarSetup.blocksHint")}
          </p>
          {personal ? (
            <ol className="sidebar-setup sidebar-setup--order">
              {sections.order.map((id, i) => (
                <li key={id} className="sidebar-setup__row" data-section={id}>
                  <span className="sidebar-setup__icon ac-num" aria-hidden="true">
                    {i + 1}
                  </span>
                  <span className="sidebar-setup__name">{sectionName(t, id, personal)}</span>
                  <span className="sidebar-setup__moves">
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      icon="chevronUp"
                      aria-label={`${t("contextMenu.moveUp")}: ${sectionName(t, id, personal)}`}
                      disabled={i === 0}
                      onClick={() => sections.put(moveSection(sections.order, id, -1))}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      icon="chevronDown"
                      aria-label={`${t("contextMenu.moveDown")}: ${sectionName(t, id, personal)}`}
                      disabled={i === sections.order.length - 1}
                      onClick={() => sections.put(moveSection(sections.order, id, 1))}
                    />
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <ol className="sidebar-setup sidebar-setup--order">
              {blocks.map((id, i) => (
                <li key={id} className="sidebar-setup__row" data-block={id}>
                  <span className="sidebar-setup__icon ac-num" aria-hidden="true">
                    {i + 1}
                  </span>
                  <span className="sidebar-setup__name">{blockName(t, id)}</span>
                  <span className="sidebar-setup__moves">
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      icon="chevronUp"
                      aria-label={`${t("contextMenu.moveUp")}: ${blockName(t, id)}`}
                      disabled={i === 0}
                      onClick={() => putBlocks(moveBlock(view, id, -1))}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      icon="chevronDown"
                      aria-label={`${t("contextMenu.moveDown")}: ${blockName(t, id)}`}
                      disabled={i === blocks.length - 1}
                      onClick={() => putBlocks(moveBlock(view, id, 1))}
                    />
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>
        {hiddenAgents.length > 0 && (
          <section>
            <GroupHeading level={3} title={t("shell.sidebarSetup.hiddenAgents")} />
            <ul className="sidebar-setup sidebar-setup--order">
              {hiddenAgents.map((a) => (
                <li key={a.id} className="sidebar-setup__row">
                  <span className="sidebar-setup__who ac-iconline">
                    <AgentAvatar agentId={a.id} name={a.name} size="sm" />
                    <span className="sidebar-setup__name">{a.name}</span>
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`${t("contextMenu.showInList")}: ${a.name}`}
                    onClick={() => show(a.id)}
                  >
                    {t("shell.sidebarSetup.showAgent")}
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </DialogBody>
      <DialogFooter>
        <Button
          variant="ghost"
          icon="undo"
          disabled={Object.keys(items ?? {}).length === 0 && sameOrder(tools.order, sidebarItemOrder(personal))}
          onClick={() => {
            save.mutate(null);
            tools.put([...sidebarItemOrder(personal)]);
          }}
        >
          {t("shell.sidebarSetup.reset")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
