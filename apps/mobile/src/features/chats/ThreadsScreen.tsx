import {
  type ThreadFilters,
  type ThreadInfo,
  useAllAgents,
  useApi,
  useChannels,
  useDms,
  useMarkAllThreadsRead,
  useTasksUnread,
  useThreadList,
  useThreadMutation,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { stopThreadWork } from "@agenteschat/client/lib/threads";
import { useLocalSearchParams } from "expo-router";
import { type ReactNode, useCallback, useDeferredValue, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { STORED } from "@/lib/storage";
import {
  Button,
  type HeaderAction,
  LargeTitleScreen,
  type LargeTitleScreenProps,
  PAGE_X,
  RefreshControl,
  SCREEN_X,
  SearchField,
  Segmented,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import type { TitleRow } from "@/ui/TitleRows";
import { LoadFailed } from "../shared/FirstUse";
import { useOrgId, usePullRefresh } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { PushedLargeTitle } from "../shared/PushedLargeTitle";
import { TeamSkyEmpty } from "../shared/TeamSkyEmpty";
import { ConversationItem } from "./ConversationRowView";
import { CollapsibleSection, useCollapsedSections } from "./HomeSection";
import {
  buildConversations,
  type ConversationRow,
  THREAD_SECTIONS,
  threadRows,
  threadSections,
  unreadThreadCount,
} from "./logic";
import { askThreadWork } from "./thread-work";
import { useRowStates } from "./useHomeNow";
import { useRowFacts } from "./useRows";
import { useWaitingItems } from "./useWaitingItems";

/** Rows whose agent moves (a long list stays light). */
const LIVE_ROWS = 8;
/** The rows say what waits on me in each thread, never who works: a thread knows its own (`threadWorkState`). */
const NO_WORK: never[] = [];

/**
 * Threads: threads and missions, a screen pushed over the tabs (`/conversations/threads`) from You › Work or a link to
 * them, in a team's workspace and a personal one alike; the tab bar has the Drive in their place (ADR 0035, addendum of
 * 2026-11-29). Under the native large title with the back button in its bar, the sections Missões and
 * Threads (collapsible, remembered) in Conversas' rows, each with its faint line ("Missão · #produto") over the name
 * and what waits on you there or its state in words, as Conversas says it; what is closed sits at the end of its
 * section. What waits on you is in Caixa, not repeated here. Loading: rows of its own shape. Empty: the sky with the
 * team, and the way to the conversations. One pane on every screen: a row pushes its thread or mission, on a large
 * screen too (ADR 0212), where the list keeps to the readable column. With replies unread, the bar's "Marcar tudo como
 * lido" reads every thread the count counts and the tasks' conversations. "Selecionar" lists the open threads I may
 * close, each a check, with a strip
 * over them: "Selecionar todas" and "Fechar", which asks first whether to stop work still running, as the web does.
 */
export function ThreadsScreen({
  inbox,
  missions = false,
}: {
  /** The agents' missions alone, a screen of their own: no tabs of threads over them. */
  missions?: boolean;
  inbox?: Pick<LargeTitleScreenProps, "left" | "actions"> & { tabs: ReactNode };
} = {}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const orgId = useOrgId();
  const markAllRead = useMarkAllThreadsRead(orgId);
  const unreadTasks = useTasksUnread(orgId).unread;
  // Rows kept while nothing in them changes, their words worked out once here: a row redraws only when its own did.
  const params = useLocalSearchParams<{ channel?: string }>();
  const [tab, setTab] = useState<NonNullable<ThreadFilters["tab"]>>(
    missions ? "missions" : params.channel ? "all" : "following",
  );
  const [query, search] = useState("");
  const [channelId, setChannel] = useState(params.channel ?? "");
  const [agentId, setAgent] = useState("");
  const [mine, setMine] = useState(false);
  const q = useDeferredValue(query.trim());
  const result = useThreadList(orgId, {
    tab,
    ...(q ? { q } : {}),
    ...(agentId ? { agentId } : {}),
    ...(channelId ? { channelId } : {}),
    ...(mine ? { mine } : {}),
    limit: 50,
  });
  const threadData = result.data;
  const channels = useChannels(orgId);
  const agents = useAllAgents(orgId);
  const dms = useDms(orgId);
  const list = {
    loading: result.isLoading,
    failed: result.isError,
    refetch: result.refetch,
    rows: useMemo(
      () =>
        buildConversations({
          dms: dms.data ?? [],
          channels: [],
          threads: threadData?.pages.flatMap((x) => x.threads) ?? [],
          includeAllThreads: true,
        }),
      [threadData, dms.data],
    ),
  };
  const filter = (title: string, options: { id: string; name: string }[], value: string, apply: (v: string) => void) =>
    void pickOne({
      title,
      value,
      search: true,
      options: [
        { key: "", label: t("mobile.workspace.all") },
        ...options.map(({ id, name }) => ({ key: id, label: name })),
      ],
    }).then((next) => {
      if (next !== null) apply(next);
    });
  const factsOf = useRowFacts();
  const stateOf = useRowStates({ rows: list.rows, work: NO_WORK, waiting: useWaitingItems().items });
  const { collapsed, toggle } = useCollapsedSections(STORED.threadsCollapsed, THREAD_SECTIONS);
  const rows = useMemo(() => threadRows(list.rows), [list.rows]);
  const pull = usePullRefresh(() => list.refetch());
  const bulk = useBulkClose();
  // The rows' threads as the server sent them: who may close each, and whether work runs there.
  const infos = useMemo(
    () => new Map((threadData?.pages.flatMap((p) => p.threads) ?? []).map((x) => [x.id, x])),
    [threadData],
  );
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const closable = useMemo(
    () =>
      rows.filter(
        (r): r is Extract<ConversationRow, { kind: "thread" | "mission" }> =>
          r.kind === "thread" && !r.closed && infos.get(r.threadId)?.canManage === true,
      ),
    [rows, infos],
  );
  const visible = picked ? closable : rows;
  const sections = useMemo(() => threadSections(visible), [visible]);
  const onPick = useCallback(
    (r: ConversationRow) =>
      r.kind === "thread" &&
      setPicked((now) => {
        const next = new Set(now);
        if (next.has(r.threadId)) next.delete(r.threadId);
        else next.add(r.threadId);
        return next;
      }),
    [],
  );
  const chosen = [...(picked ?? [])].flatMap((id) => infos.get(id) ?? []);
  const actions: HeaderAction[] = picked
    ? [{ icon: "check", sf: "checkmark", label: t("mobile.common.done"), onPress: () => setPicked(null) }]
    : [
        ...(unreadThreadCount(list.rows) + unreadTasks > 0 || markAllRead.isPending
          ? [
              {
                icon: "checks",
                sf: "checkmark.circle",
                label: t("unreads.markAll"),
                disabled: markAllRead.isPending,
                onPress: () =>
                  markAllRead.mutate(undefined, {
                    onError: (error) => toast({ title: errorText(t, error, i18n.language), icon: "x" }),
                  }),
              } satisfies HeaderAction,
            ]
          : []),
        ...(closable.length > 0
          ? [
              {
                icon: "checkc",
                sf: "checklist",
                label: t("threads.pickShort"),
                onPress: () => setPicked(new Set()),
              } satisfies HeaderAction,
            ]
          : []),
      ];
  let live = 0;
  const cells: TitleRow[] = [];
  if (!list.loading)
    for (const section of sections) {
      const off = sections.length > 1 && collapsed.includes(section.key);
      if (sections.length > 1)
        cells.push({
          key: `section:${section.key}`,
          render: () => (
            <CollapsibleSection
              title={t(`mobile.threads.section.${section.key}`)}
              collapsed={off}
              onToggle={() => toggle(section.key)}
            >
              {null}
            </CollapsibleSection>
          ),
        });
      if (off) continue;
      section.rows.forEach((r, i) => {
        const active = live++ < LIVE_ROWS;
        cells.push({
          key: r.key,
          render: () => (
            <ConversationItem
              row={r}
              facts={factsOf(r)}
              divider={i > 0}
              live={active}
              {...(picked ? { onPick, picked: picked.has(r.threadId) } : {})}
            />
          ),
        });
      });
    }
  if (result.hasNextPage)
    cells.push({
      key: "more",
      render: () => (
        <Button
          variant="text"
          label={t("mobile.proposals.more")}
          disabled={result.isFetchingNextPage}
          onPress={() => void result.fetchNextPage()}
        />
      ),
    });
  const content = (
    <>
      {inbox?.tabs}
      {inbox && picked && actions.length > 0 && (
        <View style={styles.controls}>
          {actions.map((a) => (
            <Button
              key={a.label}
              size="sm"
              variant="secondary"
              label={a.label}
              disabled={!!a.disabled}
              onPress={a.onPress}
            />
          ))}
        </View>
      )}
      {!picked && (
        <View style={styles.search}>
          <SearchField
            value={query}
            onChangeText={search}
            placeholder={t("mobile.tabs.search")}
            accessibilityLabel={t("mobile.tabs.search")}
          />
          {!missions && (
            <Segmented
              size="page"
              value={tab}
              wide
              items={["following", "all", "closed", "archived"].map((key) => ({
                key,
                label: t(`mobile.workspace.${key}`),
              }))}
              onChange={(key) => setTab(key as typeof tab)}
            />
          )}
          <View style={styles.controlsRow}>
            <Button
              size="sm"
              variant={mine ? "primary" : "secondary"}
              label={t("mobile.workspace.mine")}
              onPress={() => setMine(!mine)}
            />
            <Button
              size="sm"
              variant={channelId ? "primary" : "secondary"}
              wrap
              label={channels.data?.find((c) => c.id === channelId)?.name || t("mobile.workspace.channel")}
              onPress={() => filter(t("mobile.workspace.channel"), channels.data ?? [], channelId, setChannel)}
            />
            <Button
              size="sm"
              variant={agentId ? "primary" : "secondary"}
              wrap
              label={agents.data?.find((c) => c.id === agentId)?.name || t("mobile.workspace.agent")}
              onPress={() => filter(t("mobile.workspace.agent"), agents.data ?? [], agentId, setAgent)}
            />
          </View>
        </View>
      )}
      {list.loading ? (
        // The sections as they will stand (closed if closed, no count until known): nothing moves when rows land.
        <>
          <CollapsibleSection
            title={t("mobile.threads.section.missions")}
            roomy
            collapsed={collapsed.includes("missions")}
            onToggle={() => toggle("missions")}
          >
            <SkeletonList rows={2} roomy />
          </CollapsibleSection>
          <CollapsibleSection
            title={t("mobile.threads.section.threads")}
            roomy
            collapsed={collapsed.includes("threads")}
            onToggle={() => toggle("threads")}
          >
            <SkeletonList rows={3} roomy />
          </CollapsibleSection>
        </>
      ) : list.failed && !threadData && rows.length === 0 ? (
        // Nothing kept to read: the list's error, with the way to ask again.
        <LoadFailed onRetry={() => void list.refetch()} size="page" />
      ) : rows.length === 0 ? (
        <TeamSkyEmpty
          title={t("mobile.empty.threads.title")}
          text={t("mobile.empty.threads.text")}
          action={
            <Button
              variant="secondary"
              size="sm"
              label={t("mobile.empty.threads.action")}
              onPress={() => router.navigate("/")}
            />
          }
        />
      ) : picked ? (
        <>
          <View style={styles.strip}>
            <Text variant="subhead" tone="muted" numberOfLines={1}>
              {t("threads.selected", { count: chosen.length })}
            </Text>
            <View style={styles.buttons}>
              {chosen.length < closable.length ? (
                <Button
                  variant="secondary"
                  size="sm"
                  label={t("threads.selectAll", { count: closable.length })}
                  onPress={() => setPicked(new Set(closable.map((r) => r.threadId)))}
                />
              ) : null}
              <Button
                variant="secondary"
                size="sm"
                label={t("threads.actions.close")}
                disabled={chosen.length === 0}
                onPress={() => bulk(chosen, () => setPicked(null))}
              />
            </View>
          </View>
        </>
      ) : null}
    </>
  );
  if (inbox)
    return (
      <LargeTitleScreen
        rows={cells}
        title={t("mobile.activity.title")}
        collapsed
        left={inbox.left}
        actions={picked ? [] : [...actions, ...(inbox.actions ?? []).slice(0, 1)]}
        pull={pull}
      >
        {content}
      </LargeTitleScreen>
    );
  return (
    <PushedLargeTitle
      rows={cells}
      title={t(missions ? "shell.missions" : "mobile.threads.title")}
      {...(actions.length > 0 ? { actions } : {})}
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
    >
      {content}
    </PushedLargeTitle>
  );
}

/** Closes the picked threads, all at once. Work still on in one asks first (`askThreadWork`). */
function useBulkClose() {
  const { t } = useTranslation();
  const toast = useToast();
  const orgId = useOrgId();
  const api = useApi();
  const mutation = useThreadMutation(orgId);
  return (threads: ThreadInfo[], done: () => void) => {
    const close = async (stop: boolean) => {
      if (stop && !(await stopThreadWork(api, orgId, threads)))
        return toast({ title: t("agentComputer.kept.stopFailed"), icon: "x" });
      done();
      const closed = await Promise.all(
        threads.map((thread) =>
          mutation.mutateAsync({ type: "action", thread, action: "close" }).then(
            () => true,
            () => false,
          ),
        ),
      );
      const count = closed.filter(Boolean).length;
      if (count > 0) toast({ title: t("threads.toast.closeMany", { count }), icon: "check" });
      if (count < threads.length) toast({ title: t("mobile.app.failed"), icon: "x" });
    };
    askThreadWork(t, threads, "close", (stop) => void close(stop));
  };
}

const styles = StyleSheet.create({
  search: { paddingHorizontal: SCREEN_X, paddingVertical: 12, gap: 12 },
  controls: { paddingHorizontal: SCREEN_X, paddingTop: 8, flexDirection: "row", flexWrap: "wrap", gap: 8 },
  controlsRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  // Under the large title, on the list's own side margin, as Agentes' strip.
  strip: { paddingHorizontal: PAGE_X, paddingTop: 4, paddingBottom: 12, gap: 8 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
