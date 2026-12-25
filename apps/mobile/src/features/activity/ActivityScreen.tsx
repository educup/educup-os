import {
  type AppNotification,
  type Approval,
  type NotificationCounts,
  type NotificationFilter,
  type Routine,
  savedScope,
  useAiStatus,
  useAllAgents,
  useApprovals,
  useChannels,
  useMembers,
  useNotificationAction,
  useNotificationBulkPending,
  useNotifications,
  useProposals,
  useRoutines,
  useSavedMessages,
  useSetChatPrefs,
  useWorkingRuns,
} from "@agenteschat/client";
import { stretchPauseMessageOf } from "@agenteschat/client/lib/action-cards";
import { approvalLines } from "@agenteschat/client/lib/approval-card";
import { approvalOriginWords } from "@agenteschat/client/lib/approval-origin";
import { approvalDoing, approvalTitle } from "@agenteschat/client/lib/approval-words";
import { computerOutageLine, isComputerOutage } from "@agenteschat/client/lib/computer-outage";
import { errorText, restrictionLine } from "@agenteschat/client/lib/errors";
import { dateFormat, formatTime, upperFirst } from "@agenteschat/client/lib/format";
import { inboxBrief } from "@agenteschat/client/lib/inbox-brief";
import { mediaWord } from "@agenteschat/client/lib/media";
import { latestText } from "@agenteschat/client/lib/message-body";
import {
  allItems,
  conversationKey,
  inboxConversations,
  inboxFilterKey,
  inboxListFilter,
  isHistoryFilter,
  teamWatchOf,
} from "@agenteschat/client/lib/notifications";
import { usageLimitLine } from "@agenteschat/client/lib/person-usage";
import { zoneOf } from "@agenteschat/client/lib/routines";
import { delegatedWork, workingPollMs } from "@agenteschat/client/lib/working";
import { useIsFocused, useLocalSearchParams } from "expo-router";
import type { TFunction } from "i18next";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { useOrg } from "@/providers/org";
import { useRealtime } from "@/providers/realtime";
import {
  Button,
  Chip,
  FacePile,
  type HeaderAction,
  type HeaderMenuItem,
  type IconName,
  LargeTitleScreen,
  LIST_AVATAR,
  LIST_INSET,
  LIST_PREVIEW,
  ListRow,
  PersonAvatar,
  Refreshing,
  SCREEN_X,
  SectionHeader,
  Segmented,
  SkeletonList,
  SwipeRow,
  Text,
  useReducedMotion,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import type { TitleRow } from "@/ui/TitleRows";
import { SharingInbox } from "../agents/Sharing";
import { ApproveAllByAgent } from "../approvals/parts";
import { TalkRequestActions } from "../chat/TalkAsks";
import { latestFirst } from "../chats/logic";
import { ThreadsScreen } from "../chats/ThreadsScreen";
import { dashboardWaitingCard } from "../dashboards/logic";
import { deviceNoticeOf, isDeviceNotice } from "../devices/logic";
import { DeviceNoticeActions, DeviceNoticeCard } from "../devices/notices";
import {
  type AppHref,
  chatHref,
  IMPROVEMENTS_HREF,
  notificationHref,
  notificationWebPath,
  routineHref,
  waitingHref,
} from "../links/logic";
import { openWebPath } from "../links/open-web";
import { useWarm } from "../links/warm";
import { ChangeRequestCard } from "../right-hand/SettingsCard";
import { chooseAction } from "../settings/parts";
import { AdminAskAdd } from "../shared/AdminAsk";
import { AgentFace, Face } from "../shared/Face";
import { LoadFailed, NoResults } from "../shared/FirstUse";
import { GroupFace } from "../shared/GroupFace";
import { useColors, useDirectory, useNow, useOrgId, usePullRefresh, useWhen } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { Tile, useLatest } from "../shared/parts";
import { useWaitingApprovals } from "../shared/queries";
import { RetryLine, TeamSkyEmpty } from "../shared/TeamSkyEmpty";
import { useTabHeader } from "../shared/tabHeader";
import { UsageLimitActions } from "../usage/people";
import { ActivitySummary } from "./ActivitySummary";
import { InboxImprovements } from "./InboxImprovements";
import { InboxSaved } from "./InboxSaved";
import { InboxText } from "./InboxText";
import { hasInboxFormatting } from "./inbox-reply";
import { indexWaiting } from "./indexWaiting";
import {
  ACTIVITY_TABS,
  type ActivityFilter,
  activityDoneAll,
  activityFilter,
  activityLocation,
  activityMenuFilters,
  activitySections,
  approvalDoingLine,
  type DayGroup,
  emojisOf,
  joinRequestLine,
  nextRoutine,
  placeOf,
  type SayWords,
  subtitleOf,
  upcomingDay,
  waitingCardOf,
  waitingRowWords,
} from "./logic";
import { useNoticeTitle } from "./noticeTitle";
import { StretchContinueNotice } from "./StretchContinue";
import { useInboxReminder } from "./useInboxReminder";

/**
 * The inbox: what waits on you on top as rows of the list (who asks, how long is left, what it is about; a request
 * and a question open on a screen of their own, where they are answered), or, with nothing waiting, the sky with
 * the team and "Nada esperando você", then the next real event (a routine's next run); then the rest by day as
 * loose rows. The filters are the bar's menu (the web's: everything, what waits, mentions, unread, the requests
 * already decided, agent improvements, done), with "Mark all as read" and "Clear all".
 * Swipe a row right to mark read or unread, left for "Feito" (a toast offers Desfazer). Tapping opens where it
 * happened. Loading: rows of the list's own shape; a load that failed is one gray line over what was kept.
 * A card decided or a row marked done leaves (fading, a little smaller) and what is under it moves up to its place;
 * the last thing waiting cleared brings the team in cheering.
 */
export function ActivityScreen() {
  const { t } = useTranslation();
  const orgId = useOrgId();
  // Links and the menu select the same filter, including when this tab is already open.
  const params = useLocalSearchParams<{ filter?: string; scope?: string; library?: string }>();
  const at = activityLocation(params);
  const { filter, library } = at;
  const scope = filter === "saved" ? savedScope(at.scope) : at.scope;
  const setFilter = (filter: ActivityFilter) => router.setParams({ filter, library: "" });
  const historyView = isHistoryFilter(filter);
  const listFilter = inboxListFilter(filter);
  const setScope = (scope: string) => router.setParams({ scope, filter: scope === "tracked" ? "all" : filter });
  const people = useMembers(orgId).data ?? [];
  const agents = useAllAgents(orgId).data ?? [];
  const sources = useChannels(orgId).data;
  const options = [
    { value: "", label: t("filters.clearAll") },
    ...(filter === "saved" ? [] : [{ value: "tracked", label: t("notifications.filter.tracked") }]),
    { value: "threads", label: t("threads.title") },
    { value: "user", label: t("members.people") },
    { value: "agent", label: t("members.agents") },
    ...(sources ?? []).filter((c) => c.isMember).map((c) => ({ value: `channel:${c.id}`, label: `#${c.name}` })),
    ...people.map((u) => ({ value: `user:${u.userId}`, label: u.name })),
    ...agents.map((a) => ({ value: `agent:${a.id}`, label: a.name })),
  ];
  const pickSource = async () => {
    const selected = await pickOne({
      title: t("notifications.filter.scope"),
      search: true,
      value: scope,
      options: options.map(({ value: key, label }) => {
        const [kind, id] = key.split(":");
        if (id && kind === "user")
          return { key, label, section: t("members.people"), leading: { kind: "person", userId: id } };
        if (id && kind === "agent")
          return { key, label, section: t("members.agents"), leading: { kind: "agent", agentId: id } };
        if (id && kind === "channel") return { key, label, section: t("mobile.chats.view.channels") };
        return { key, label, section: t("notifications.filter.scope") };
      }),
    });
    if (selected !== null) setScope(selected);
  };
  const list = useNotifications(orgId, listFilter, historyView ? "" : scope);
  const proposals = useProposals(orgId, filter === "proposals");
  const saved = useSavedMessages(orgId, filter === "saved", scope);
  const approvals = useApprovals(orgId);
  const liveDir = useDirectory();
  const focused = useIsFocused();
  const liveRuns = useWorkingRuns(
    orgId,
    focused && filter === "following" && !scope && !library,
    workingPollMs(useRealtime().status === "open"),
  );
  const items = useMemo(() => allItems(list.data), [list.data]);
  const represented = useMemo(() => new Set(items.map((n) => n.source.threadId ?? n.source.messageId)), [items]);
  const handoffs =
    filter === "following" && !scope
      ? delegatedWork(liveRuns.data).filter(([r]) => r && !represented.has(r.threadId ?? r.messageId ?? r.channelId))
      : [];
  const [lastPending, setLastPending] = useState("");
  const pending = items
    .filter((n) => n.waiting || !n.readAt)
    .flatMap((n) => {
      const href =
        n.kind === "agent_question" && n.source.questionId ? (`/question/${n.id}` as AppHref) : notificationHref(n);
      return href ? [{ id: n.id, href }] : [];
    });
  const nextPending = pending[(pending.findIndex((n) => n.id === lastPending) + 1) % Math.max(1, pending.length)];
  const [expanded, setExpanded] = useState<string | null>(null);
  const { heads, related } = useMemo(() => inboxConversations(items), [items]);
  const counts = list.data?.pages[0]?.counts;
  const grouped = ACTIVITY_TABS.includes(filter);
  const { waiting, days } = activitySections(grouped ? heads : items, filter, new Date(useNow(60_000)));
  const toast = useToast();
  const waitingCount = scope ? waiting.length : Math.max(waiting.length, counts?.waiting ?? waiting.length);
  const brief =
    filter === "all" && !scope && !list.isPlaceholderData && (waiting.length || days.length)
      ? inboxBrief(waiting, days, waitingCount, list.hasNextPage)
      : null;
  const pull = usePullRefresh(
    filter === "proposals"
      ? proposals.refetch
      : filter === "saved"
        ? saved.refetch
        : filter === "requests"
          ? approvals.refetch
          : list.refetch,
  );
  const tabHeader = useTabHeader();
  // What every row reads alike, read once here and handed down as plain values: a row's read, done and their undo
  // (one function), whether "Clear all" or its undo is under way, and the AIs a "computer ready" row opens by.
  const { mutate: act } = useNotificationAction(orgId);
  const busy = useNotificationBulkPending(orgId);
  const ai = useAiStatus(
    orgId,
    items.some((n) => n.kind === "computer_ready"),
  ).data;
  const track = useTracking();
  const requests = useWaitingApprovals();
  const index = useMemo(() => indexWaiting(requests), [requests]);
  const clearAll = useClearAll(listFilter, counts, items, busy);
  // What a row opens is asked for as the finger lands on it (one function for every row).
  const warm = useWarm();
  // The requests behind approval rows, by id: a row says what the agent wants to do once its request is known.
  const approvalById = useMemo(() => new Map((approvals.data ?? []).map((a) => [a.id, a])), [approvals.data]);
  // The filters, then what acts on the whole list: one menu in the bar (the system's on iOS, a sheet on Android).
  const menu: HeaderMenuItem[] = [
    ...((!historyView || filter === "saved") && !library
      ? [
          {
            icon: FILTERS_ICON,
            sf: "line.3.horizontal.decrease",
            label: t("notifications.filter.scope"),
            onPress: () => void pickSource(),
          } satisfies HeaderMenuItem,
        ]
      : []),
    ...activityMenuFilters(historyView && filter !== "saved").map((f) => ({
      icon: f === filter ? ("check" as const) : FILTER_ICON[f].icon,
      sf: f === filter ? ("checkmark" as const) : FILTER_ICON[f].sf,
      label: t(inboxFilterKey(f)),
      onPress: () => setFilter(f),
    })),
    ...(!library && !historyView && !scope && filter !== "done" && filter !== "snoozed" && (counts?.unread ?? 0) > 0
      ? [
          {
            icon: "checks" as const,
            sf: "envelope.open" as const,
            label: t("notifications.readAll"),
            onPress: () =>
              act(
                { type: "readAll", filter: listFilter },
                { onError: (e) => toast({ title: errorText(t, e), icon: "x" }) },
              ),
          },
        ]
      : []),
    ...(clearAll && !library && !scope && !historyView
      ? [{ icon: "archive" as const, sf: "archivebox" as const, label: clearAll.label, onPress: clearAll.onPress }]
      : []),
  ];
  const filters: HeaderAction = {
    icon: FILTERS_ICON,
    sf: "line.3.horizontal.decrease",
    label: t("notifications.filters"),
    menu,
    onPress: () =>
      chooseAction(
        t("notifications.filters"),
        menu.map((m) => ({ label: m.label, icon: m.icon, onPress: m.onPress })),
        t("mobile.common.cancel"),
      ),
  };
  const libraryAction: HeaderAction = {
    icon: "message",
    sf: "bubble.left.and.bubble.right",
    label: t("threads.title"),
    onPress: () => router.setParams({ library: "threads" }),
  };
  const header = {
    ...tabHeader,
    actions: library ? tabHeader.actions : [libraryAction, filters, ...tabHeader.actions],
  };
  const reduced = useReducedMotion();
  // The clear page cheers only when the person saw something waiting here and it is gone now, not when the tab
  // opens with nothing waiting.
  const clear =
    days.length === 0 &&
    !list.hasNextPage &&
    !list.isPlaceholderData &&
    waiting.length === 0 &&
    !list.isLoading &&
    !(list.isError && !list.data) &&
    (filter === "forYou" || filter === "all" || filter === "waiting") &&
    !reduced;
  const hadWaiting = useRef(false);
  if (waiting.length > 0) hadWaiting.current = true;
  const cheer = clear && hadWaiting.current;
  useEffect(() => {
    if (clear) hadWaiting.current = false;
  }, [clear]);
  const tabs = (
    <View style={styles.tabs}>
      <Segmented
        size="page"
        wide="fit"
        value={filter}
        items={ACTIVITY_TABS.map((key) => ({
          key,
          label: t(inboxFilterKey(activityFilter(key))),
        }))}
        onChange={(key) => setFilter(activityFilter(key))}
      />
    </View>
  );
  // The source picked, with its way off.
  const scopeChip = scope ? (
    <Button
      variant="secondary"
      size="sm"
      wrap
      hint={t("filters.clearAll")}
      label={`${options.find((o) => o.value === scope)?.label ?? t("filters.clearAll")} ×`}
      onPress={() => setScope("")}
    />
  ) : null;
  if (library)
    return (
      <ThreadsScreen
        inbox={{
          ...header,
          tabs: (
            <>
              <View style={styles.filters}>
                <Button
                  size="sm"
                  variant="secondary"
                  hint={t("mobile.activity.title")}
                  label={`${t("threads.title")} ×`}
                  onPress={() => router.setParams({ library: "" })}
                />
              </View>
            </>
          ),
        }}
      />
    );
  if (filter === "saved")
    return (
      <LargeTitleScreen collapsed title={t("mobile.activity.title")} {...header} pull={pull}>
        {tabs}
        {scopeChip && <View style={styles.filters}>{scopeChip}</View>}
        <InboxSaved saved={saved} {...(scope ? { onClear: () => setScope("") } : {})} />
      </LargeTitleScreen>
    );
  if (historyView)
    return (
      <LargeTitleScreen
        collapsed
        title={t("mobile.activity.title")}
        {...header}
        pull={pull}
        grouped={filter === "proposals"}
      >
        <SectionHeader title={t(inboxFilterKey(filter))} />
        {filter === "proposals" ? (
          <InboxImprovements proposals={proposals} onClear={() => setFilter("all")} />
        ) : (
          <DecidedRequests approvals={approvals} onClear={() => setFilter("all")} />
        )}
      </LargeTitleScreen>
    );
  const renderWaiting = (item: AppNotification, divider: boolean) => {
    const request = item.source.approvalId ? index.byId.get(item.source.approvalId) : undefined;
    const onCard = request?.messageId ? (index.counts.get(request.messageId) ?? 0) : 0;
    return (
      <WaitingRow
        item={item}
        divider={divider}
        request={request}
        onCard={onCard}
        track={track}
        act={act}
        warm={warm}
        ai={ai}
      />
    );
  };
  const renderNotice = (n: AppNotification, divider: boolean, clock = false) => (
    <ActivityRow
      track={track}
      item={n}
      approval={n.kind === "approval" && n.source.approvalId ? approvalById.get(n.source.approvalId) : undefined}
      divider={divider}
      href={notificationHref(n, ai)}
      busy={busy}
      act={act}
      warm={warm}
      clock={clock}
    />
  );
  const cells: TitleRow[] = [];
  const append = (head: AppNotification, render: TitleRow["render"]) => {
    cells.push({ key: `${filter}:${head.id}`, render });
    const more = grouped ? related.get(head.id) : undefined;
    if (!more) return;
    const key = conversationKey(head);
    const show = expanded === key;
    cells.push({
      key: `toggle:${head.id}`,
      render: () => (
        <View style={styles.activityToggle}>
          <Button
            variant="secondary"
            size="sm"
            label={show ? t("notifications.hideActivity") : t("notifications.showActivity", { total: more.length + 1 })}
            onPress={() => setExpanded(show ? null : key)}
          />
        </View>
      ),
    });
    if (show)
      for (const item of more)
        cells.push({
          key: `child:${item.id}`,
          render: () => (item.waiting ? renderWaiting(item, true) : renderNotice(item, true)),
        });
  };
  for (const [i, n] of waiting.entries()) {
    append(n, () =>
      isDeviceNotice(n.kind) ? (
        <View style={styles.cards}>
          <DeviceNoticeCard item={n} first={i === 0} />
        </View>
      ) : (
        renderWaiting(n, i > 0 && !isDeviceNotice(waiting[i - 1]?.kind ?? ""))
      ),
    );
  }
  for (const [group, groupItems] of days) {
    cells.push({
      key: `day:${group}`,
      render: () => <SectionHeader title={t(`mobile.activity.day.${group satisfies DayGroup}`)} />,
    });
    for (const [i, n] of groupItems.entries()) append(n, () => renderNotice(n, i > 0, group === "yesterday"));
  }
  if (list.hasNextPage)
    cells.push({
      key: "more",
      render: () => (
        <View style={styles.more}>
          <Button
            variant="secondary"
            size="sm"
            label={t("mobile.activity.more")}
            loading={list.isFetchingNextPage}
            onPress={() => {
              if (!list.isFetchingNextPage) void list.fetchNextPage();
            }}
          />
        </View>
      ),
    });
  return (
    <LargeTitleScreen collapsed title={t("mobile.activity.title")} {...header} pull={pull} rows={cells}>
      {tabs}
      {(scope || nextPending || filter === "all" || !grouped) && (
        <View style={styles.filters}>
          {filter === "all" && (
            <Button
              variant="secondary"
              size="sm"
              wrap
              label={t("notifications.filter.done")}
              onPress={() => setFilter("done")}
            />
          )}
          {!grouped && (
            <Button
              variant="secondary"
              size="sm"
              hint={t("filters.clearAll")}
              label={`${t(inboxFilterKey(filter))} ×`}
              onPress={() => setFilter("all")}
            />
          )}
          {scopeChip}
          {!historyView && nextPending && (
            <Button
              variant="secondary"
              size="sm"
              label={t("notifications.filter.nextPending")}
              onPress={() => {
                setLastPending(nextPending.id);
                router.push(nextPending.href);
              }}
            />
          )}
        </View>
      )}
      {handoffs.map((group) => {
        const r = group[0];
        return r ? (
          <ListRow
            leading={<AgentFace agentId={r.agentId} size={LIST_AVATAR} live={false} />}
            key={r.key}
            title={
              t("notifications.filter.delegated") +
              " · " +
              group.map((w) => liveDir.nameOf({ type: "agent", id: w.agentId })).join(", ")
            }
            onPress={() => router.push(chatHref(r.channelId, r.threadId, r.messageId))}
          />
        ) : null;
      })}
      {!scope && (filter === "forYou" || filter === "all" || filter === "waiting") ? <SharingInbox /> : null}
      <Refreshing busy={list.isPlaceholderData} label={t("common.loading")}>
        {brief ? (
          <ActivitySummary
            brief={brief}
            approvals={approvalById}
            onWaiting={() => setFilter("waiting")}
            onSelect={(n) => {
              const href = n.waiting ? waitingHref(n, ai) : notificationHref(n, ai);
              const web = href ? null : notificationWebPath(n, orgId);
              if (!href && !web) {
                if (n.waiting) setFilter("waiting");
                return;
              }
              if (!n.readAt) act({ type: "read", item: n, read: true });
              openActivityLink(href, web);
            }}
          />
        ) : null}
        {waiting.length > 0 ? (
          <>
            <SectionHeader title={t("mobile.home.waiting")} count={waitingCount} />
            {!scope && <ApproveAllByAgent />}
          </>
        ) : list.isLoading ? (
          <>
            <SectionHeader title={t("mobile.activity.day.today")} />
            <SkeletonList rows={3} />
            <SectionHeader title={t("mobile.activity.day.yesterday")} />
            <SkeletonList rows={1} />
          </>
        ) : list.isError && !list.data ? (
          // Nothing kept to read: the list's error, with the way to ask again.
          <LoadFailed onRetry={() => void list.refetch()} size="page" />
        ) : days.length === 0 &&
          !scope &&
          !list.hasNextPage &&
          !list.isPlaceholderData &&
          (filter === "forYou" || filter === "all" || filter === "waiting") ? (
          <AllClear cheer={cheer} />
        ) : days.length === 0 && !handoffs.length && !list.isPlaceholderData && !list.hasNextPage ? (
          <NoResults
            size="page"
            icon="filter"
            title={
              scope
                ? t("notifications.noneHere")
                : filter === "done"
                  ? t("mobile.activity.noneDone")
                  : t(inboxFilterKey(filter))
            }
            {...(!scope && filter !== "done" ? { subtitle: t("notifications.noneHere") } : {})}
            label={t("filters.clearAll")}
            onPress={() => {
              router.setParams({ scope: "", filter: scope ? filter : "all" });
            }}
          />
        ) : null}
        {/* Kept rows under a load that failed: the line says so, what loaded stays readable. */}
        {list.isError && list.data && !list.isLoading ? <RetryLine onRetry={() => void list.refetch()} /> : null}
      </Refreshing>
    </LargeTitleScreen>
  );
}

const ANDROID = Platform.OS === "android";

/**
 * The filters' button in the bar: Material's filter mark on Android (the bulleted list read as "show as a list"), the
 * list's own glyph where iOS draws it in a pane (its bar's button is the system's symbol).
 */
const FILTERS_ICON = Platform.OS === "android" ? "filter" : "list";

/** An improvement notice stays in this tab and switches the same filter as the menu. */
function openActivityLink(href: AppHref | null, web: string | null) {
  if (href === IMPROVEMENTS_HREF) router.setParams({ filter: "proposals" });
  else if (href) router.push(href);
  else if (web) openWebPath(web);
}

/** Each filter's mark in the bar's menu (the chosen one shows the check instead). */
const FILTER_ICON: Record<ActivityFilter, { icon: IconName; sf: HeaderMenuItem["sf"] }> = {
  forYou: { icon: "message", sf: "person" },
  following: { icon: "bell", sf: "bell" },
  snoozed: { icon: "wait", sf: "clock" },
  all: { icon: "list", sf: "tray" },
  waiting: { icon: "wait", sf: "hourglass" },
  mentions: { icon: "message", sf: "at" },
  updates: { icon: "bell", sf: "bell" },
  unread: { icon: "bell", sf: "circle.fill" },
  saved: { icon: "bookmark", sf: "bookmark" },
  requests: { icon: "shield", sf: "checkmark.shield" },
  proposals: { icon: "bulb", sf: "lightbulb" },
  done: { icon: "archive", sf: "archivebox" },
};

/**
 * One thing waiting on you, as a row of the list (no card, no buttons): who asks, when it came, and what it is about
 * in up to two lines. An approval says what the agent wants to do and when it asked. Nothing counts down on a request
 * (ADR 0273). A request and a question open on a screen of their own, where they are answered; anything else opens
 * where it happened.
 */
function useTracking() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const change = useSetChatPrefs(useOrgId());
  const snooze = useInboxReminder();
  return useLatest((n: AppNotification) => {
    const tracked = !!org?.chatPrefs?.tracking?.[n.id];
    return chooseAction(
      t("notifications.filter.tracked"),
      [
        ...(n.doneAt ? [] : [{ label: t("notifications.snooze"), onPress: () => void snooze(n) }]),
        {
          label: t(tracked ? "notifications.filter.untrack" : "notifications.filter.track"),
          onPress: () => change.mutate({ tracking: { [n.id]: !tracked } }),
        },
      ],
      t("mobile.common.cancel"),
    );
  });
}
const WaitingRow = memo(function WaitingRow({
  item: n,
  divider,
  request,
  onCard,
  track,
  act,
  warm,
  ai,
}: {
  item: AppNotification;
  divider: boolean;
  request: Approval | undefined;
  onCard: number;
  track: ReturnType<typeof useTracking>;
  act: NotificationAct;
  warm: ReturnType<typeof useWarm>;
  ai: ReturnType<typeof useAiStatus>["data"];
}) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const dir = useDirectory();
  const when = useWhen();
  const c = useColors();

  const card = waitingCardOf(n);
  // A widget's alert, or an agent asking to publish a dashboard (ADR 0135): its own line.
  const dash = dashboardWaitingCard(n, t as unknown as (key: string, values?: Record<string, unknown>) => string);
  // Someone asking to join: who asked (the first names, how many in all), with their faces.
  const join = card.kind === "join" ? joinRequestLine(t, n) : null;
  const notice = useNoticeTitle(n);
  // What the right hand found (ADR 0177 §1): the problem in the reader's language.
  const found = teamWatchOf(n);
  const actor = n.actors[0];
  const who = actor ? { type: actor.type === "agent" ? "agent" : "person", id: actor.id } : null;
  const name = dir.nameOf(who);
  // An approval says what the agent wants to do (ADR 0273): its name on line 1, "Wants to update …" under it.
  const wants =
    card.kind === "approval" && request
      ? approvalDoingLine(t, name, approvalDoing(t, request, i18n.language), i18n.language)
      : null;
  const title =
    card.kind === "approval" && request
      ? [wants?.action, onCard > 1 ? t("approval.all.waitingCount", { count: onCard }) : null]
          .filter(Boolean)
          .join(" · ")
      : join
        ? join.text
        : card.kind === "limit" || found
          ? notice.title
          : card.kind === "approval"
            ? t("notifications.source.approval")
            : (dash?.title ?? card.title);
  // A routine's trouble opens the routine; the computer being ready, Connect an AI while no agent has one.

  // A question is answered on its own screen; a card of several requests opens where they are.
  const href = waitingHref(n, ai);
  // No screen of its own in the app (the workspace's billing hold): its page on the web, so a tap is never a dead end.
  const web = href ? null : notificationWebPath(n, orgId);

  // When it was asked (an approval: when the agent asked), never the time left.
  const asked = card.kind === "approval" ? (request?.createdAt ?? n.createdAt) : n.updatedAt;
  const unread = n.readAt === null;
  const words = waitingRowWords(t, n, i18n.language, name, title, wants);
  const open = () => {
    if (unread) act({ type: "read", item: n, read: true });
    openActivityLink(href, web);
  };
  const leading = who ? (
    <Face who={who} size={LIST_AVATAR} mode="idle" live={false} />
  ) : join ? (
    <FacePile size={JOIN_FACE} ground={c.bg}>
      {join.faces.map((face, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: two names at most, and two people can share one
        <PersonAvatar key={`${i}-${face}`} name={face} size={JOIN_FACE} />
      ))}
    </FacePile>
  ) : (
    <Tile icon="bell" size={LIST_AVATAR} />
  );
  return (
    <View>
      <ListRow
        onLongPress={() => track(n)}
        onPress={href || web ? open : undefined}
        onTouchStart={href ? () => warm(href) : undefined}
        accessibilityRole="button"
        accessibilityLabel={words.label}
        unread={unread}
        leading={leading}
        {...(!who && join ? { leadingSize: JOIN_FACE } : {})}
        title={words.title}
        titleLines={2}
        time={when.short(asked)}
        trailing={<Chip size="sm" label={words.badge} tone="wait" />}
        sub={words.sub || null}
      />
      {/* A person asks for more (ADR 0141): raised or refused right here, under the row. */}
      {card.kind === "limit" ? (
        <View style={styles.change}>
          <UsageLimitActions n={n} />
        </View>
      ) : null}
      {/* The list's hairline on iOS; Material's full-width lists draw none (as `ListRow`). */}
      {divider && !ANDROID ? <View style={[styles.divider, { backgroundColor: c.separator }]} /> : null}
    </View>
  );
});

/**
 * "Pedidos decididos": the requests already approved, refused or expired, newest first, each opening the request
 * with how it ended.
 */
function DecidedRequests({ approvals, onClear }: { approvals: ReturnType<typeof useApprovals>; onClear: () => void }) {
  const { t } = useTranslation();
  const dir = useDirectory();
  const when = useWhen();
  const warm = useWarm();
  const decided = useMemo(
    () =>
      (approvals.data ?? [])
        .filter((a) => a.status !== "pending")
        .sort((a, b) => latestFirst(a.decidedAt ?? a.expiresAt, b.decidedAt ?? b.expiresAt)),
    [approvals.data],
  );
  // Approved and waiting for a request asked before it: "Na fila", as the web's rows say.
  const lines = useMemo(() => approvalLines(approvals.data ?? []), [approvals.data]);
  const stateOf = (a: Approval) =>
    lines.get(a.id)?.waitsOn ? "queued" : a.status === "pending" ? "expired" : a.status;
  if (approvals.isPending) return <SkeletonList rows={3} />;
  if (approvals.isError && !approvals.data) return <LoadFailed onRetry={() => void approvals.refetch()} size="page" />;
  if (decided.length === 0)
    return (
      <NoResults
        size="page"
        icon="filter"
        title={t("notifications.noneRequests")}
        label={t("filters.clearAll")}
        onPress={onClear}
      />
    );
  return (
    <>
      {decided.map((a, i) => (
        <ListRow
          key={a.id}
          onPress={() => router.push(`/approval/${a.id}`)}
          onTouchStart={() => warm(`/approval/${a.id}`)}
          accessibilityRole="button"
          divider={i > 0}
          leading={<AgentFace agentId={a.agentId} size={LIST_AVATAR} live={false} />}
          title={dir.liveAgentName(a.agentId) ?? t("channel.unknownAgent")}
          titleLines={2}
          time={when.short(a.decidedAt ?? a.expiresAt)}
          // How it ended, in one word after what it was.
          sub={[approvalTitle(t, a), t(`approvals.status.${stateOf(a)}`)].join(" · ")}
        />
      ))}
    </>
  );
}

/**
 * Nothing waits on you, right on the page: the sky with the team on its horizon, "Nada esperando você" and one calm
 * line (no card, no button), then the next real event as one line (a routine's next run: its agent, its name and
 * when), which opens the routine; the history follows within the first thumb. `cheer`: the person just cleared the
 * last thing waiting, and the team comes in happy (`TeamSkyEmpty`).
 */
function AllClear({ cheer }: { cheer: boolean }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const deleting = Boolean(useOrg().org?.deletion);
  const dir = useDirectory();
  const routines = useRoutines(orgId);
  // Being deleted, its routines' slots pass: none is next (the server says so too, once the list is read again).
  const next = useMemo(() => (deleting ? null : nextRoutine<Routine>(routines.data ?? [])), [deleting, routines.data]);
  const nextAgent = next ? dir.agentById.get(next.agentId) : undefined;
  const when = useWhen();
  const date = next?.nextRunAt ? nextRunWords(t, when, next.nextRunAt, zoneOf(next)) : null;
  const reduced = useReducedMotion();
  // The last card decided: the clear page fades in where the cards were.
  return (
    <Animated.View entering={reduced ? undefined : FadeIn.duration(160)}>
      <TeamSkyEmpty
        title={t("mobile.activityNow.clear.title")}
        text={t("mobile.activityNow.clear.text")}
        celebrate={cheer}
      />
      {/* The next run as a row of the list below it: who, the routine's name on one line, and when. */}
      {next ? (
        <>
          <SectionHeader title={t("routines.panel.nexts")} />
          <ListRow
            onPress={() => router.push(routineHref(next.id))}
            accessibilityRole="button"
            leading={
              nextAgent ? (
                <AgentFace agentId={nextAgent.id} size={LIST_AVATAR} live={false} />
              ) : (
                <Tile icon="clock" size={LIST_AVATAR} />
              )
            }
            title={next.name}
            sub={
              date
                ? nextAgent
                  ? t("mobile.activityNow.next.routineOf", { agent: nextAgent.name, when: date })
                  : t("mobile.activityNow.next.routine", { when: date })
                : null
            }
            subLines={1}
          />
        </>
      ) : null}
    </Animated.View>
  );
}

/** When the next run is: "hoje às 18:00", "amanhã às 9:00", "qua, 12 nov às 9:00". */
function nextRunWords(t: TFunction, when: ReturnType<typeof useWhen>, iso: string, timeZone: string): string {
  const day = upcomingDay(iso, new Date(), timeZone);
  const time = formatTime(when.locale, iso, timeZone);
  const date =
    day === "today"
      ? t("mobile.activityNow.next.today", { time })
      : day === "tomorrow"
        ? t("mobile.activityNow.next.tomorrow", { time })
        : t("mobile.activityNow.next.later", {
            day: dateFormat(when.locale, {
              weekday: "short",
              day: "numeric",
              month: "short",
              ...(timeZone ? { timeZone } : {}),
            })
              .format(new Date(iso))
              .replace(/\./g, ""),
            time,
          });
  return date;
}

/**
 * "Clear all" in the bar, as the web's: everything listed goes to Feitas but what waits on you, and the toast offers
 * Desfazer. Only for the current filter, with something to move.
 */
function useClearAll(
  filter: NotificationFilter,
  counts: NotificationCounts | undefined,
  items: AppNotification[],
  busy: boolean,
): HeaderAction | null {
  const { t } = useTranslation();
  const orgId = useOrgId();
  // Its own: the toast's undo follows this call's answer, which a row's action (the rows share one) would replace.
  const act = useNotificationAction(orgId);
  const toast = useToast();
  const command = activityDoneAll(filter, counts, items);
  if (!command) return null;
  const run = () =>
    act.mutate(command, {
      onSuccess: (res) => {
        if (!res.ids.length) return;
        toast({
          title: t("mobile.activity.doneAllToast", { count: res.ids.length }),
          action: {
            label: t("mobile.activity.undo"),
            onPress: () =>
              act.mutate(
                { type: "undoneMany", ids: res.ids },
                { onError: (e) => toast({ title: errorText(t, e), icon: "x" }) },
              ),
          },
        });
      },
      onError: (e) => toast({ title: errorText(t, e), icon: "x" }),
    });
  return { icon: "check", sf: "checkmark.circle", label: t("notifications.doneAll"), disabled: busy, onPress: run };
}

/**
 * One item, in Conversas' row: the faces, who did what (the names bold)
 * and when, the snippet and where; a red dot on the right while unread. Swipe right to mark read or unread,
 * left for "Feito"; tapping opens where it happened. Exported for the preview's rows (`app/preview/kit/rows`).
 */
export const ActivityRow = memo(function ActivityRow({
  item: n,
  approval,
  divider,
  href,
  busy,
  act,
  warm,
  clock = false,
  track,
}: {
  track: ReturnType<typeof useTracking>;
  item: AppNotification;
  /** An approval row's request, when it is known: the row says what the agent wants to do (ADR 0273). */
  approval?: Approval | undefined;
  divider: boolean;
  /**
   * Where a tap opens (`notificationHref`): a routine's trouble opens the routine; the computer being ready, Connect an
   * AI while no agent has one.
   */
  href: AppHref | null;
  /** "Clear all" or its undo is under way: the row doesn't swipe. */
  busy: boolean;
  /** The screen's read and done (`useNotificationAction`). */
  act: NotificationAct;
  /** Asks for what `href` opens as the finger lands (`useWarm`, the screen's one). */
  warm: (href: string | null) => void;
  /** Its section's header says its day ("Ontem"): the time alone, as the web's inbox. */
  clock?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const c = useColors();
  const when = useWhen();
  const toast = useToast();
  // No screen of its own in the app (the workspace's billing hold): its page on the web, so a tap is never a dead end.
  const web = href ? null : notificationWebPath(n, orgId);
  const unread = n.readAt === null;

  // Who did what, as the island says it too; a restriction or several agents' failures go under it.

  const { parts, names, title, restriction, failed } = useNoticeTitle(n);
  // Coded words in the person's language: why a routine paused or failed, who asked for an approval.
  const say: SayWords = (w, otherwise = "") => {
    const tt = t as unknown as (key: string, options?: Record<string, unknown>) => string;
    return tt(w.key, { ...w.values, defaultValue: w.fallback ? tt(w.fallback) : otherwise });
  };
  // An approval whose request is known says what the agent wants to do: "Ada" over "Wants to update …" (ADR 0273),
  // and under it who asked while nobody watched, then the agent's why (as the web's row).
  const wants = approval ? approvalDoingLine(t, names, approvalDoing(t, approval, i18n.language), i18n.language) : null;
  const origin = wants ? approvalOriginWords({ origin: n.latest.origin }) : null;
  // A GIF or a sticker with no words says which (ADR 0091).
  const line = wants
    ? [origin ? say(origin) : "", n.latest.text ?? ""].filter(Boolean).join(" · ")
    : subtitleOf(
        n,
        say,
        (kind) => mediaWord(t, kind),
        (l) => latestText(t, l),
      );
  const sub = restriction
    ? restrictionLine(t, restriction.code, restriction.facts)
    : isComputerOutage(n)
      ? [placeOf(n), computerOutageLine(t, n, i18n.language)].filter(Boolean).join(" · ")
      : n.kind === "usage_limit"
        ? usageLimitLine(t, n)
        : // What the right hand found (ADR 0177 §1) is the title itself: nothing under it says it again.
          n.kind === "team_watch" || n.kind === "budget_paused"
          ? ""
          : failed
            ? failed.sub
            : // Where first, then the words, as the web inbox ("#canal · snippet"). A widget's or routine's name is
              // often its line too: said once ("Assinaturas hoje", not twice).
              [emojisOf(n).join(" "), [...new Set([placeOf(n), line].filter(Boolean))].join(" · ")]
                .filter(Boolean)
                .join(" ");
  const time = clock ? when.time(n.updatedAt) : when.short(n.updatedAt);
  // As Conversas' rows: line 1 who (the names alone, one line, the time on their baseline), line 2 what they did and
  // where. A sentence that doesn't open with the names (or has none) is line 1 itself, on one line too.
  const [lead = "", did = ""] = parts;
  const byNames = wants
    ? Boolean(wants.action)
    : !failed && !restriction && parts.length === 2 && lead.trim() === "" && Boolean(names);
  const action = wants ? wants.action : byNames ? upperFirst(did.trim(), i18n.language) : "";
  const subject = (n.kind === "thread_reply" || n.kind === "mention") && n.source.threadId && placeOf(n);
  const source = n.source.channelName ? `#${n.source.channelName}` : "";
  const second = subject
    ? [[names ? title : t("threads.title"), source].filter(Boolean).join(" · "), line].filter(Boolean).join("\n")
    : byNames
      ? [action, sub].filter(Boolean).join(" · ")
      : sub;

  // The swipe taps on its own (SwipeRow); VoiceOver's actions call these too.
  const toggleRead = () => {
    if (!busy) act({ type: "read", item: n, read: unread });
  };
  // In "Feitas" the same swipe moves it back to the inbox. Marked done, a toast offers the way back for a moment.
  const isDone = Boolean(n.doneAt);
  const done = () => {
    if (busy) return;
    act({ type: "done", item: n, done: !isDone });
    if (!isDone)
      toast({
        title: t("mobile.activity.doneToast"),
        subtitle: title,
        action: { label: t("mobile.activity.undo"), onPress: () => act({ type: "done", item: n, done: false }) },
      });
  };
  const doneLabel = isDone ? t("mobile.activity.restore") : t("mobile.activity.done");
  const open = () => {
    if (unread) act({ type: "read", item: n, read: true });
    openActivityLink(href, web);
  };
  const faces = n.actors.slice(0, n.count > 1 ? 2 : 1);
  const leading =
    faces.length === 0 ? (
      <Tile icon="bell" size={LIST_AVATAR} />
    ) : faces.length === 1 ? (
      <Face who={faceOf(faces[0])} size={LIST_AVATAR} live={false} />
    ) : (
      // Two who did it: the pair as a group's face is drawn, the second over the first.
      <GroupFace
        agentIds={faces.filter((a) => a.type === "agent").map((a) => a.id)}
        personIds={faces.filter((a) => a.type !== "agent").map((a) => a.id)}
        size={LIST_AVATAR}
      />
    );
  const a11y = [wants?.whole ?? title, subject ? source : "", sub, time, unread ? t("mobile.activity.unread") : null]
    .filter(Boolean)
    .join(", ");
  return (
    <View>
      <SwipeRow
        // While "Clear all" or its undo is under way, a row doesn't swipe.
        left={
          busy
            ? undefined
            : {
                label: unread ? t("mobile.activity.markRead") : t("mobile.activity.markUnread"),
                icon: unread ? "check" : "bell",
                color: c.agent,
                ink: c.onAgent,
                onAction: toggleRead,
              }
        }
        // On the green, the page's color reads in both themes (white in light, near black on dark's light green).
        right={
          busy
            ? undefined
            : { label: doneLabel, icon: isDone ? "undo" : "archive", color: c.ok, ink: c.bg, onAction: done }
        }
      >
        <View style={{ backgroundColor: c.bg }}>
          <ListRow
            onLongPress={() => track(n)}
            onPress={open}
            onTouchStart={href ? () => warm(href) : undefined}
            accessibilityRole="button"
            accessibilityLabel={a11y}
            accessibilityActions={[
              { name: "read", label: unread ? t("mobile.activity.markRead") : t("mobile.activity.markUnread") },
              { name: "done", label: doneLabel },
            ]}
            onAccessibilityAction={(e) => {
              if (e.nativeEvent.actionName === "read") toggleRead();
              if (e.nativeEvent.actionName === "done") done();
            }}
            dot={unread}
            unread={unread}
            leading={leading}
            title={subject || (byNames ? names : (wants?.title ?? title))}
            titleLines={2}
            time={time}
            sub={
              second && !restriction && hasInboxFormatting(second) ? (
                <Text
                  variant="small"
                  tone={unread ? "ink2" : "muted"}
                  numberOfLines={subject ? 3 : 2}
                  style={LIST_PREVIEW}
                >
                  <InboxText>{second}</InboxText>
                </Text>
              ) : (
                second || null
              )
            }
            subLines={restriction ? 0 : subject ? 3 : undefined}
          />
        </View>
      </SwipeRow>
      {/* A change someone sent with "Pedir a um admin" (ADR 0137): decided on its card, here. */}
      {n.kind === "change_request" ? (
        <View style={styles.change}>
          <ChangeRequestCard n={n} />
        </View>
      ) : null}
      {/* The agent's model left its plan's list: another one chosen from here. */}
      {n.kind === "plan_model_dropped" && href && !n.doneAt ? (
        <View style={styles.change}>
          <Button variant="secondary" size="sm" label={t("mobile.activity.chooseModel")} onPress={open} />
        </View>
      ) : null}
      {/* An agent holds the person's phone: Stop; a computer lends its internet: Turn off. Right here (nothing, and no
          room for it, once it's done). */}
      {deviceActionable(n) ? (
        <View style={styles.change}>
          <DeviceNoticeActions item={n} />
        </View>
      ) : null}
      {/* Someone asks to add an agent to a channel: added right here. */}
      {n.kind === "admin_ask" && n.latest.reason === "channel_agent" && !n.doneAt ? (
        <View style={styles.change}>
          <AdminAskAdd n={n} />
        </View>
      ) : null}
      {/* Someone asks to talk to an agent I look after: decided right here. */}
      {n.kind === "talk_request" && !n.doneAt ? (
        <View style={styles.change}>
          <TalkRequestActions n={n} />
        </View>
      ) : null}
      {/* Agents paused to check with the person: they go on from here. */}
      {stretchPauseMessageOf(n) ? (
        <View style={styles.change}>
          <StretchContinueNotice n={n} />
        </View>
      ) : null}
      {/* A person asks for more (ADR 0141): raised or refused right here. */}
      {n.kind === "usage_limit" && n.latest.statusTo === "request" && !n.doneAt ? (
        <View style={styles.change}>
          <UsageLimitActions n={n} />
        </View>
      ) : null}
      {/* The list's hairline on iOS; Material's full-width lists draw none (as `ListRow`). */}
      {divider && !ANDROID ? <View style={[styles.divider, { backgroundColor: c.separator }]} /> : null}
    </View>
  );
});

/** A notification's read, done and their undo, as the screen hands it to its rows. */
type NotificationAct = ReturnType<typeof useNotificationAction>["mutate"];

/** Whether a device notice still has its button under the row (`DeviceNoticeActions` draws it only then). */
function deviceActionable(n: AppNotification): boolean {
  if (!isDeviceNotice(n.kind) || n.doneAt) return false;
  const d = deviceNoticeOf(n);
  return (
    (d?.kind === "device.in_use" && Boolean(d.phoneId)) ||
    (d?.kind === "device.internet_shared" && Boolean(d.machineId))
  );
}

/** The faces of who asks to join, side by side, overlapping (their initials). */
const JOIN_FACE = 30;
const faceOf = (a: AppNotification["actors"][number] | undefined) =>
  a ? { type: a.type === "agent" ? "agent" : "person", id: a.id } : null;

const styles = StyleSheet.create({
  tabs: { paddingHorizontal: SCREEN_X },
  activityToggle: { alignItems: "flex-start", paddingLeft: LIST_INSET, paddingRight: SCREEN_X, paddingBottom: 8 },
  filters: {
    paddingHorizontal: SCREEN_X,
    paddingVertical: 8,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  // A device's card among the rows, at the screen's margin.
  cards: { paddingHorizontal: 16, paddingVertical: 6 },
  // What is decided right under a row starts at the row's words (the text column at 80), not under its face.
  change: { paddingLeft: LIST_INSET, paddingRight: 16, paddingBottom: 12 },
  divider: { position: "absolute", top: 0, left: LIST_INSET, right: 0, height: StyleSheet.hairlineWidth },
  more: { alignItems: "center", paddingTop: 20, paddingBottom: 8 },
});
