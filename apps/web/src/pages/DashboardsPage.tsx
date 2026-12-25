import type { DashboardSummary } from "@agenteschat/client";
import { dashboardGroups, useDashboards, useMembers } from "@agenteschat/client";
import {
  Button,
  EmptyState,
  FactLine,
  GroupHeading,
  Icon,
  PageHeader,
  SearchField,
  Segmented,
  Toolbar,
} from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AskAgentButton } from "@/components/AskAgentButton";
import { DashboardThumb } from "@/components/dashboards/DashboardThumb";
import { NewDashboardDialog } from "@/components/dashboards/NewDashboardDialog";
import { BoardFacts, roleNames, useCustomRoles } from "@/components/dashboards/parts";
import { ErrorState, LoadingCards } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useRightHandLook } from "@/hooks/useRightHandLook";
import { usePageTitle } from "@/lib/page-title";
import { STORAGE_KEYS, storage, storedStrings } from "@/lib/storage";
import "./dashboards.css";

/**
 * Dashboards (ADR 0135 §14): "My Home" first, then the boards the person sees, grouped as the workspace's, their
 * roles' and only theirs, each a card with its widgets' thumbnail, who made it, how many widgets and when it was
 * updated; "New dashboard" makes one. With only "My Home", the right hand under it says what a dashboard is, with
 * New dashboard and an ask to it, and the header's button steps aside: one way in.
 */
export function DashboardsPage() {
  const { org, me } = useOrg();
  return <Directory key={JSON.stringify([org.id, me.user.id])} />;
}

type Scope = "all" | "favorites" | "mine" | "shared";
type Favorites = { ids: Set<string>; toggle: (id: string) => void };

function Directory() {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  usePageTitle([t("dashboards.title")]);
  const list = useDashboards(org.id);
  const [scope, setScope] = useState<Scope>("all");
  const [query, setQuery] = useState("");
  const key = `${STORAGE_KEYS.dashboardFavorites}.${org.id}.${me.user.id}`;
  const [ids, setIds] = useState(() => new Set(storedStrings(key)));
  const favorites = {
    ids,
    toggle(id: string) {
      const next = new Set(ids);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      storage.set(key, JSON.stringify([...next]));
      setIds(next);
    },
  };
  const term = query.trim().toLocaleLowerCase();
  const matches = (text: string) => text.toLocaleLowerCase().includes(term);
  const showHome = (scope === "all" || scope === "mine") && matches(t("dashboards.home"));
  const members = useMembers(org.id);
  const roles = useCustomRoles(org.id);
  const [creating, setCreating] = useState(false);
  const look = useRightHandLook();
  const boards = (list.data?.dashboards ?? []).filter((b) => b.kind === "board");
  const visible = boards.filter(
    (b) =>
      (scope === "all" ||
        (scope === "favorites" ? ids.has(b.id) : scope === "mine" ? b.mine : b.audience !== "private")) &&
      (matches(b.title) || matches(b.about ?? "")),
  );
  const groups = dashboardGroups(visible);
  const myRoleIds = members.data?.find((m) => m.userId === me.user.id)?.roleIds ?? [];
  const myRoles = roleNames(roles, myRoleIds);
  const onlyHome = boards.length === 0;
  const homeCard = list.data && (
    <>
      <DashboardThumb thumbs={list.data.home?.thumbs ?? []} />
      <span className="db-card__text">
        <span className="db-card__title">
          <Icon name="home" size={16} tone="muted" />
          {t("dashboards.home")}
        </span>
        <FactLine
          facts={[
            {
              key: "widgets",
              icon: "grid",
              text: t("dashboards.meta.widgets", { count: list.data.home?.widgetCount ?? 0 }),
            },
          ]}
        />
      </span>
    </>
  );
  return (
    <div className="page page--list dashboards">
      <PageHeader
        title={t("dashboards.title")}
        actions={
          !(list.data && onlyHome) && (
            <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
              {t("dashboards.new")}
            </Button>
          )
        }
      >
        {!onlyHome && (
          <Toolbar
            search={
              <SearchField
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onClear={() => setQuery("")}
                clearLabel={t("filters.clearSearch")}
                placeholder={t("dashboards.findBoard")}
                aria-label={t("dashboards.findBoard")}
              />
            }
          >
            <Segmented
              label={t("dashboards.title")}
              value={scope}
              onValueChange={setScope}
              options={[
                { value: "all", label: t("dashboards.allBoards") },
                { value: "favorites", label: t("dashboards.favorites") },
                { value: "mine", label: t("dashboards.owned") },
                { value: "shared", label: t("dashboards.sharedBoards") },
              ]}
            />
          </Toolbar>
        )}
      </PageHeader>
      {list.isLoading && <LoadingCards count={3} />}
      {list.isError && !list.data && <ErrorState error={list.error} onRetry={() => void list.refetch()} />}
      {list.data && (
        <div className="ac-groups">
          {!showHome && !visible.length && (
            <EmptyState
              title={t("dashboards.noMatch")}
              actions={
                <Button
                  onClick={() => {
                    setScope("all");
                    setQuery("");
                  }}
                >
                  {t("dashboards.resetDirectory")}
                </Button>
              }
            />
          )}
          {showHome && (
            <section className="db-group" aria-label={t("dashboards.home")}>
              <div className="db-list">
                {/* With another board on Início (ADR 0135 §18), My Home opens as a board page of its own. */}
                {list.data.homeDashboardId ? (
                  <Link
                    to="/org/$orgId/dashboards/$dashboardId"
                    params={{ orgId: org.id, dashboardId: "home" }}
                    className="ac-card ac-card--interactive db-card"
                  >
                    {homeCard}
                  </Link>
                ) : (
                  <Link
                    to="/org/$orgId/home"
                    params={{ orgId: org.id }}
                    className="ac-card ac-card--interactive db-card"
                  >
                    {homeCard}
                  </Link>
                )}
              </div>
            </section>
          )}
          {onlyHome && (
            <EmptyState
              className="db-empty"
              size="page"
              agent={look}
              title={t("dashboards.first.title")}
              actions={
                <>
                  <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
                    {t("dashboards.new")}
                  </Button>
                  <AskAgentButton draft={t("dashboards.first.ask")} />
                </>
              }
            >
              {t("dashboards.first.text")}
            </EmptyState>
          )}
          <BoardGroup
            favorites={favorites}
            title={t("dashboards.groups.workspace")}
            hint={null}
            boards={groups.workspace}
            homeId={list.data.homeDashboardId}
            defaultId={list.data.defaultDashboardId}
          />
          <BoardGroup
            favorites={favorites}
            title={t("dashboards.groups.roles")}
            hint={myRoles ? t("dashboards.groups.rolesHint", { roles: myRoles }) : null}
            boards={groups.roles}
            homeId={list.data.homeDashboardId}
          />
          <BoardGroup
            favorites={favorites}
            title={t("dashboards.groups.mine")}
            hint={null}
            boards={groups.mine}
            homeId={list.data.homeDashboardId}
          />
        </div>
      )}
      <NewDashboardDialog open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

function BoardGroup({
  favorites,
  title,
  hint,
  boards,
  homeId,
  defaultId,
}: {
  title: string;
  hint: string | null;
  boards: DashboardSummary[];
  favorites: Favorites;
  /** The board on Início, marked "On Home". */
  homeId: string | null;
  defaultId?: string | null | undefined;
}) {
  const { t } = useTranslation();
  if (boards.length === 0) return null;
  return (
    <section className="db-group" aria-label={title}>
      <GroupHeading title={title} hint={hint ? { name: hint, text: hint, icon: "person" } : undefined} />
      <div className="db-list">
        {boards.map((b) => (
          <div className="db-entry" key={b.id}>
            <BoardCard board={b} onHome={b.id === homeId} workspaceDefault={b.id === defaultId} />
            <Button
              iconOnly
              icon="star"
              variant="ghost"
              className="db-favorite"
              aria-label={t("dashboards.favoriteToggle", { title: b.title })}
              aria-pressed={favorites.ids.has(b.id)}
              onClick={() => favorites.toggle(b.id)}
            />
          </div>
        ))}
      </div>
    </section>
  );
}

/** A board on the list: its thumbnail, its title (a lock when not the whole workspace's), who made it, its size. */
function BoardCard({
  board: b,
  onHome,
  workspaceDefault,
}: {
  board: DashboardSummary;
  onHome: boolean;
  workspaceDefault: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  return (
    <Link
      to="/org/$orgId/dashboards/$dashboardId"
      params={{ orgId: org.id, dashboardId: b.id }}
      className="ac-card ac-card--interactive db-card"
      aria-label={b.title}
    >
      <DashboardThumb thumbs={b.thumbs} />
      <span className="db-card__text">
        <span className="db-card__title">
          <span className="db-card__name">{b.title}</span>
          {b.audience !== "workspace" && <Icon name="lock" size={14} tone="muted" />}
        </span>
        {onHome && (
          <span className="ac-chip db-card__home">
            <Icon name="home" size={14} />
            {t("dashboards.onHome")}
          </span>
        )}
        {workspaceDefault && (
          <span className="ac-chip db-card__home">
            <Icon name="globe" size={14} />
            {t("dashboards.workspaceDefault")}
          </span>
        )}
        {/* Only yours: who made it goes without saying. */}
        <BoardFacts
          owner={b.audience === "private" ? null : b.owner}
          mine={b.mine}
          widgets={b.widgetCount}
          updatedAt={b.updatedAt}
        />
      </span>
    </Link>
  );
}
