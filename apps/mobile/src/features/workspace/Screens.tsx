import {
  type AppNotification,
  useAuthConfig,
  useCalendar,
  useChannels,
  useIssues,
  useNotificationCount,
  useNotifications,
  useOverview,
  useRecents,
  useRoutines,
  useWorkingRuns,
} from "@agenteschat/client";
import { addDays } from "@agenteschat/client/lib/calendar";
import { dayOverview, priorities, upcomingRoutines } from "@agenteschat/client/lib/home";
import { can } from "@agenteschat/client/lib/permissions";
import { recentName } from "@agenteschat/client/lib/recents";
import { rightHandOf } from "@agenteschat/client/lib/right-hand";
import { appsTitle } from "@agenteschat/client/lib/studio-link";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { GroupedHeader, GroupedList, GroupedRow, LargeTitleScreen, SCREEN_X } from "@/ui";
import { router } from "@/ui/navigation";
import { HomeWidgets } from "../chats/HomeWidgets";
import { usePins } from "../chats/pins";
import { chatHref, notificationHref, recentHref, routineHref } from "../links/logic";
import { useOpenDm } from "../new/useOpenDm";
import { useDirectory, useMeId, useNow, useOrgId, usePullRefresh } from "../shared/hooks";
import { useTabHeader } from "../shared/tabHeader";
import { type Destination, destinations, type Section } from "./layout";
import { usePreferences } from "./preferences";

const go = (d: Destination) => router.navigate(destinations[d]);
const pages: Destination[] = ["tasks", "missions", "calendar", "drive", "wiki", "dashboards"];
export function MoreScreen() {
  const { t } = useTranslation();
  const { org, orgId } = useOrg();
  const support = useOverview(orgId).data?.support || can(org, "manage_connectors");
  const apps = useAuthConfig().data?.workspaceApps;
  return (
    <LargeTitleScreen grouped title={t("mobile.workspace.more")} {...useTabHeader()}>
      <WorkspaceGroup>
        {pages.map((k) => (
          <GroupedRow key={k} label={t(`mobile.workspace.${k}`)} chevron onPress={() => go(k)} />
        ))}
        {apps && <GroupedRow label={appsTitle} chevron onPress={() => router.navigate("/apps")} />}
        {support && <GroupedRow label={t("supportInbox.title")} chevron onPress={() => router.navigate("/support")} />}
        <GroupedRow label={t("mobile.workspace.store")} chevron onPress={() => go("store")} />
        <GroupedRow label={t("mobile.workspace.settings")} chevron onPress={() => go("settings")} />
      </WorkspaceGroup>
      <View style={styles.last}>
        <Customize />
      </View>
    </LargeTitleScreen>
  );
}
function Customize() {
  const { t } = useTranslation();
  return (
    <WorkspaceGroup>
      <GroupedRow label={t("mobile.workspace.customize")} accent chevron onPress={() => router.push("/me/start")} />
    </WorkspaceGroup>
  );
}
type Item = { key: string; label: string; sub?: string; open: () => void };
function notice(n: AppNotification, t: string): Item {
  const href = notificationHref(n);
  return {
    key: n.id,
    label: n.latest.title || n.latest.text || t,
    open: () => {
      if (href && !n.waiting) router.push(href);
      else router.navigate(n.waiting ? "/activity?filter=waiting" : "/activity");
    },
  };
}
export function HomeScreen() {
  const { t, i18n } = useTranslation();
  const id = useOrgId();
  const { sections, hidden } = usePreferences();
  const dir = useDirectory();
  const meId = useMeId();
  const { pins } = usePins();
  const channels = useChannels(id);
  const badge = useNotificationCount(id);
  const [collapsed, setCollapsed] = useState(false);
  const runs = useWorkingRuns(id);
  const docs = useRecents(id);
  const routines = useRoutines(id);
  const openDm = useOpenDm();
  const assistant = rightHandOf(dir.agents);
  const tasks = useIssues(id, "", "", { mine: true });
  const now = useNow(60000);
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const events = useCalendar(id, today.toISOString(), addDays(today, 7).toISOString());
  const waiting = useNotifications(id, "waiting");
  const recent = useNotifications(id, "all");
  const pull = usePullRefresh(() =>
    Promise.all([
      badge.refetch(),
      runs.refetch(),
      docs.refetch(),
      routines.refetch(),
      tasks.refetch(),
      events.refetch(),
      waiting.refetch(),
      recent.refetch(),
    ]),
  );
  const counts = dayOverview(now, meId, tasks.data, events.data?.events);
  const metric = (
    label: string,
    query: { isError: boolean; refetch: () => Promise<unknown> },
    value: number | undefined,
    open: () => void,
  ) => (
    <GroupedRow
      label={label}
      value={query.isError ? t("common.retry") : value === undefined ? t("common.loading") : String(value)}
      chevron
      onPress={query.isError ? () => void query.refetch() : open}
    />
  );
  const inbox = t("mobile.workspace.activity");
  const lists: Record<
    Exclude<Section, "overview" | "brief" | "ask" | "widgets">,
    { target: Destination; items: Item[] }
  > = {
    documents: {
      target: "drive",
      items: (docs.data ?? [])
        .filter((p) => p.kind === "file" && p.artifactId)
        .map((p) => ({
          key: p.artifactId ?? recentName(p),
          label: recentName(p),
          open: () => router.push(recentHref(p)),
        })),
    },
    routines: {
      target: "agents",
      items: upcomingRoutines(routines.data ?? [], now).map((r) => ({
        key: r.id,
        label: r.name,
        sub: new Date(r.nextRunAt ?? "").toLocaleString(i18n.language),
        open: () => router.push(routineHref(r.id)),
      })),
    },
    favorites: {
      target: "chats",
      items: pins.channels.flatMap(
        (key) =>
          channels.data
            ?.filter((c) => c.id === key && (c.isMember || c.visibility === "public"))
            .map((c) => ({ key, label: `#${c.name}`, open: () => router.push(chatHref(key, null)) })) ?? [],
      ),
    },
    attention: {
      target: "activity",
      items: (waiting.data?.pages[0]?.items ?? []).filter((n) => n.waiting && !n.doneAt).map((n) => notice(n, inbox)),
    },
    recent: {
      target: "activity",
      items: (recent.data?.pages[0]?.items ?? []).filter((n) => !n.waiting).map((n) => notice(n, inbox)),
    },
    tasks: {
      target: "tasks",
      items: priorities(tasks.data ?? []).map((i) => ({
        key: i.id,
        label: i.title,
        open: () => router.push(`/issues/${i.number}`),
      })),
    },
    working: {
      target: "agents",
      items: (runs.data ?? [])
        .filter((r) => r.status === "running")
        .map((r) => ({
          key: r.runId,
          label: dir.nameOf({ type: "agent", id: r.agentId }),
          open: () => (r.channelId ? router.push(chatHref(r.channelId, r.threadId)) : go("agents")),
        })),
    },
    upcoming: {
      target: "calendar",
      items: (events.data?.events ?? [])
        .filter(
          (e) =>
            Date.parse(e.end) > now &&
            !e.rsvp.some((p) => p.type === "person" && p.id === meId && p.status === "declined"),
        )
        .sort((a, b) => a.start.localeCompare(b.start))
        .map((e) => ({
          key: e.id + e.start,
          label: e.title,
          sub: new Date(e.start).toLocaleString(i18n.language),
          open: () => go("calendar"),
        })),
    },
  };
  return (
    <LargeTitleScreen grouped title={t("mobile.workspace.home")} {...useTabHeader()} pull={pull}>
      {sections
        .filter((s) => !hidden.includes(s))
        .map((s) => {
          if (s === "overview")
            return (
              <WorkspaceGroup
                key={s}
                title={today.toLocaleDateString(i18n.language, { weekday: "long", month: "long", day: "numeric" })}
              >
                {metric(t("home.layout.waiting"), badge, badge.data?.attention ?? badge.data?.waiting, () =>
                  router.navigate("/activity?filter=forYou"),
                )}
                {metric(
                  t("home.layout.working"),
                  runs,
                  runs.data
                    ? new Set(runs.data.filter((r) => r.status === "running").map((r) => r.agentId)).size
                    : undefined,
                  () => go("agents"),
                )}
                {metric(t("home.layout.dueToday"), tasks, counts.tasks, () => router.push("/issues?due=today"))}
                {metric(t("home.layout.remaining"), events, counts.events, () => go("calendar"))}
              </WorkspaceGroup>
            );
          const title =
            s === "brief" || s === "documents"
              ? t(`notifications.filter.${s}`)
              : s === "routines"
                ? t("home.layout.routines")
                : s === "tasks"
                  ? t("notifications.filter.prioritiesToday")
                  : s === "favorites"
                    ? t("sidebarFavorites.title")
                    : t(`mobile.workspace.${s}`);
          if (s === "brief")
            return assistant ? (
              <WorkspaceGroup key={s} title={title}>
                <GroupedRow
                  icon="agent"
                  label={assistant.name}
                  chevron
                  onPress={() =>
                    openDm({ agentId: assistant.id }, { compose: true, text: t("notifications.filter.briefPrompt") })
                  }
                />
              </WorkspaceGroup>
            ) : null;
          if (s === "ask")
            return (
              <WorkspaceGroup key={s}>
                <GroupedRow icon="agent" label={title} chevron onPress={() => go("agents")} />
              </WorkspaceGroup>
            );
          if (s === "widgets")
            return <HomeWidgets key={s} limit={3} collapsed={collapsed} onToggle={() => setCollapsed(!collapsed)} />;
          const { target, items } = lists[s];
          if (!items.length) return null;
          return (
            <WorkspaceGroup key={s} title={title}>
              {items.slice(0, 3).map((i) => (
                <GroupedRow key={i.key} label={i.label} {...(i.sub ? { sub: i.sub } : {})} chevron onPress={i.open} />
              ))}
              <GroupedRow
                label={t("home.seeAll")}
                accent
                onPress={() => (s === "attention" ? router.navigate("/activity?filter=waiting") : go(target))}
              />
            </WorkspaceGroup>
          );
        })}
      <View style={styles.last}>
        <Customize />
      </View>
    </LargeTitleScreen>
  );
}

// The widget carousel owns its own gutters. Inset only the grouped cards.
function WorkspaceGroup({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <View style={title ? styles.group : styles.standalone}>
      {title ? <GroupedHeader>{title}</GroupedHeader> : null}
      <GroupedList>{children}</GroupedList>
    </View>
  );
}

const styles = StyleSheet.create({
  last: { paddingBottom: 16 },
  group: { paddingHorizontal: SCREEN_X },
  standalone: { paddingHorizontal: SCREEN_X, paddingTop: 16 },
});
