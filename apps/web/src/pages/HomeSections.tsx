import {
  type Dashboard,
  type HomeTile,
  useCalendar,
  useChannels,
  useIssues,
  useNotificationCount,
  useSaveLayout,
} from "@agenteschat/client";
import { addDays, startOfDay } from "@agenteschat/client/lib/calendar";
import { toYmd } from "@agenteschat/client/lib/format";
import { dayOverview, priorities } from "@agenteschat/client/lib/home";
import { Button, Checkbox } from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { Fragment, type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { BoardTile } from "@/components/widgets/WidgetBoard";
import { useSidebarFavorites } from "@/hooks/useSidebarPins";

import { STORAGE_KEYS, storage, storedStrings } from "@/lib/storage";

export const sections = [
  "overview",
  "ask",
  "waiting",
  "working",
  "tasks",
  "events",
  "widgets",
  "recent",
  "results",
  "routines",
  "favorites",
  "documents",
  "brief",
] as const;
type Part = (typeof sections)[number];
export function homeOrder(saved: string[]) {
  if (!saved.length)
    saved = ["overview", "events", "working", "tasks", "widgets", "routines", "ask", "!waiting", "!recent", "!results"];
  const unique = new Set<Part>();
  for (const key of saved) for (const part of sections) if (key === part || key === `!${part}`) unique.add(part);
  return [...new Set([...unique, ...sections])].map((id) => ({
    id,
    visible: id === "brief" ? saved.includes(id) : !saved.includes(`!${id}`),
  }));
}
export function HomeSections({
  children,
  keepTiles,
  board,
  editing,
}: {
  children: Record<Exclude<Part, "widgets">, ReactNode> & {
    widgets: (
      separate: boolean,
      hidden: boolean,
      native: Partial<Record<HomeTile["key"], { title: string; body: ReactNode }>>,
    ) => ReactNode;
  };
  keepTiles: boolean;
  board: Dashboard;
  editing: boolean;
}) {
  const { org, me } = useOrg();
  const { t } = useTranslation();
  const key = `${STORAGE_KEYS.homeSections}.${org.id}.${me.user.id}`;

  const [edited, setCustom] = useState(() => storedStrings(key).length > 0);
  const custom = edited || !keepTiles;
  const [rows, setRows] = useState(() => homeOrder(storedStrings(key)));
  const layout = useSaveLayout(org.id);
  const titleOf = (id: Part) =>
    id === "brief" || id === "documents"
      ? t(`notifications.filter.${id}`)
      : id === "favorites"
        ? t("sidebarFavorites.title")
        : t(`home.layout.${id}`);
  const inGrid = (id: Part) => id !== "waiting" && id !== "working" && board.tiles.some((tile) => tile.key === id);
  const native = Object.fromEntries(
    rows.flatMap(({ id, visible }) =>
      id !== "widgets" && visible && inGrid(id) ? [[id, { title: titleOf(id), body: children[id] }]] : [],
    ),
  );
  function toggleGrid(id: HomeTile["key"]) {
    const position =
      1 + Math.max(0, ...board.tiles.map((t) => t.position), ...board.widgets.map((w) => w.layout.position));
    const tiles: HomeTile[] = inGrid(id)
      ? board.tiles.filter((t) => t.key !== id)
      : [...board.tiles, { key: id, w: 8, h: 4, position }];
    layout.mutate({ dashboardId: board.id, home: true, widgets: [], tiles });
  }
  function save(next: typeof rows) {
    storage.set(key, JSON.stringify(next.map((r) => (r.visible ? r.id : `!${r.id}`))));

    setCustom(true);
    setRows(next);
  }
  function move(i: number, step: number) {
    const copy = rows.slice();
    const target = i + step;
    if (target < 0 || target >= rows.length) return;
    const row = copy[i];
    if (!row) return;
    copy.splice(i, 1);
    copy.splice(target, 0, row);
    save(copy);
  }
  return (
    <>
      {editing && (
        <section className="home-settings" aria-label={t("home.layout.customize")}>
          {rows.map(({ id, visible }, i) => {
            const title =
              id === "brief" || id === "documents"
                ? t(`notifications.filter.${id}`)
                : id === "favorites"
                  ? t("sidebarFavorites.title")
                  : t(`home.layout.${id}`);
            return (
              <div key={id} className="home-choice">
                <label htmlFor={`home-${id}`}>
                  <Checkbox
                    id={`home-${id}`}
                    checked={visible}
                    aria-label={title}
                    onCheckedChange={() => save(rows.map((r) => (r.id === id ? { ...r, visible: !r.visible } : r)))}
                  />
                  {title}
                </label>
                {board.canEdit && id !== "widgets" && id !== "waiting" && id !== "working" && (
                  <Button
                    icon="grid"
                    variant="ghost"
                    size="sm"
                    iconOnly
                    aria-label={`${t("widgets.home")} · ${title}`}
                    aria-pressed={inGrid(id)}
                    disabled={layout.isPending}
                    onClick={() => toggleGrid(id)}
                  />
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  icon="chevronUp"
                  aria-label={t("home.layout.up", { title })}
                  disabled={!i}
                  onClick={() => move(i, -1)}
                />
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  icon="chevronDown"
                  aria-label={t("home.layout.down", { title })}
                  disabled={i === rows.length - 1}
                  onClick={() => move(i, 1)}
                />
              </div>
            );
          })}
        </section>
      )}
      {rows.map(({ id, visible }) => (
        <Fragment key={id}>
          {id === "widgets"
            ? children.widgets(custom, !visible, native)
            : visible && !inGrid(id) && (custom || (id !== "working" && id !== "waiting")) && children[id]}
        </Fragment>
      ))}
    </>
  );
}
export function MyTasks() {
  const { org } = useOrg();
  const { t } = useTranslation();
  const list = useIssues(org.id, "", "", { mine: true, poll: false });
  const tasks = priorities(list.data ?? []).slice(0, 5);
  if (!tasks?.length) return null;
  const params = { orgId: org.id };
  return (
    <div className="home-sec">
      <BoardTile
        organize={null}
        title={t("notifications.filter.prioritiesToday")}
        action={
          <Link className="home-sec__more" to="/org/$orgId/issues" params={params} search={{ scope: "mine" }}>
            {t("home.seeAll")}
          </Link>
        }
      >
        <ul className="home-list">
          {tasks.map((task) => (
            <li key={task.id}>
              <Link
                className="home-row ac-mediarow ac-mediarow--row"
                to="/org/$orgId/issues"
                params={params}
                search={{ scope: "mine", open: task.number }}
              >
                <span className="ac-ellipsis">{task.title}</span>
              </Link>
            </li>
          ))}
        </ul>
      </BoardTile>
    </div>
  );
}
export function UpcomingEvents({ now }: { now: number }) {
  const { org, me } = useOrg();
  const { t, i18n } = useTranslation();
  const day = startOfDay(new Date(now));
  const calendar = useCalendar(org.id, day.toISOString(), addDays(day, 14).toISOString());
  const events = calendar.data?.events
    .filter(
      (e) =>
        Date.parse(e.end) > now &&
        !e.rsvp.some((p) => p.type === "person" && p.id === me.user.id && p.status === "declined"),
    )
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
    .slice(0, 5);
  if (!events?.length) return null;
  const params = { orgId: org.id };
  return (
    <div className="home-sec">
      <BoardTile
        organize={null}
        title={t("home.layout.events")}
        action={
          <Link className="home-sec__more" to="/org/$orgId/calendar" params={params}>
            {t("home.seeAll")}
          </Link>
        }
      >
        <ul className="home-list">
          {events.map((e) => (
            <li key={e.id + e.start}>
              <Link
                className="home-row ac-mediarow ac-mediarow--row"
                to="/org/$orgId/calendar"
                params={params}
                search={{ open: e.id, day: toYmd(new Date(e.start)) }}
              >
                <span className="ac-mediarow__body home-row__body">
                  <span className="ac-ellipsis">{e.title}</span>
                  <time className="home-row__meta" dateTime={e.start}>
                    {new Date(e.start).toLocaleString(i18n.language, {
                      dateStyle: "medium",
                      timeStyle: e.allDay ? undefined : "short",
                    })}
                  </time>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </BoardTile>
    </div>
  );
}

export function Overview({ now, working }: { now: number; working: number | undefined }) {
  const { org, me } = useOrg();
  const { t, i18n } = useTranslation();
  const params = { orgId: org.id };
  const day = startOfDay(new Date(now));
  const tasks = useIssues(org.id, "", "", { mine: true, poll: false });
  const calendar = useCalendar(org.id, day.toISOString(), addDays(day, 14).toISOString());
  const badge = useNotificationCount(org.id).data;
  const counts = dayOverview(now, me.user.id, tasks.data, calendar.data?.events);
  return (
    <section className="home-today" aria-label={t("home.layout.overview")}>
      <time dateTime={toYmd(day)}>
        {day.toLocaleDateString(i18n.language, { weekday: "long", day: "numeric", month: "long" })}
      </time>
      <div className="home-metrics">
        <Link to="/org/$orgId/notifications" params={params}>
          <strong>{badge?.attention ?? badge?.waiting ?? "…"}</strong>
          {t("home.layout.waiting")}
        </Link>
        <Link to="/org/$orgId/task-manager" params={params}>
          <strong>{working ?? "…"}</strong>
          {t("home.layout.working")}
        </Link>
        <Link to="/org/$orgId/issues" params={params} search={{ scope: "mine", due: "today" }}>
          <strong>{counts.tasks ?? "…"}</strong>
          {t("home.layout.dueToday")}
        </Link>
        <Link to="/org/$orgId/calendar" params={params} search={{ day: toYmd(day) }}>
          <strong>{counts.events ?? "…"}</strong>
          {t("home.layout.remaining")}
        </Link>
      </div>
    </section>
  );
}

export function FavoriteChannels() {
  const { org } = useOrg();
  const { t } = useTranslation();
  const { pins } = useSidebarFavorites();
  const channels = useChannels(org.id);
  const visible = pins.channels.flatMap(
    (id) => channels.data?.filter((c) => c.id === id && (c.isMember || c.visibility === "public")) ?? [],
  );
  if (!visible.length) return null;
  return (
    <div className="home-sec">
      <BoardTile organize={null} title={t("sidebarFavorites.title")}>
        <ul className="home-list">
          {visible.map((c) => (
            <li key={c.id}>
              <Link
                className="home-row ac-mediarow ac-mediarow--row"
                to="/org/$orgId/c/$channelId"
                params={{ orgId: org.id, channelId: c.id }}
              >
                <span className="ac-ellipsis">#{c.name}</span>
              </Link>
            </li>
          ))}
        </ul>
      </BoardTile>
    </div>
  );
}
