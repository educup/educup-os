import { type DashboardSummary, dashboardGroups, useDashboards } from "@agenteschat/client";
import { mayAsk } from "@agenteschat/client/lib/audience";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { rightHandOf } from "@agenteschat/client/lib/right-hand";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { readValueSync, STORED, writeValueSync } from "@/lib/storage";
import { useOrg } from "@/providers/org";
import {
  Button,
  EmptyState,
  GroupedHeader,
  GroupedList,
  IconButton,
  RefreshControl,
  SearchField,
  Segmented,
  SkeletonList,
} from "@/ui";
import { router } from "@/ui/navigation";
import { boardHref } from "../links/logic";
import { useOpenDm } from "../new/useOpenDm";
import { LoadFailed, useEmptyLook } from "../shared/FirstUse";
import { useDirectory, useMeId, useOrgId, usePullRefresh } from "../shared/hooks";
import { PushedLargeTitle } from "../shared/PushedLargeTitle";
import { HOME } from "./logic";
import { BoardRow } from "./parts";
import { filteredBoards } from "./placements";

/** Opens "New dashboard". */
export const openNewBoard = () => router.push("/board-new");

/**
 * Dashboards, pushed from "See all" over the home's widgets (ADR 0135; the tab bar stays as it is): My Home on top (the
 * person's own widgets), then the boards of the whole workspace, of the person's roles and only theirs, each with a
 * thumbnail of its widgets and its name (the one on Início says "On Home"). A row pushes the board; "+" in the bar (the system's
 * own bar button) makes a new one.
 * With only My Home, the right hand under it says what a dashboard is, with Novo painel and an ask to it, as the
 * web's: the bar's "+" steps aside, one way in.
 */
export function DashboardsScreen() {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const list = useDashboards(orgId);
  const pull = usePullRefresh(list.refetch);
  const [filter, setFilter] = useState("all");
  const [query, search] = useState("");
  const scope = `${orgId}.${useMeId()}`;
  const [allStars, store] = useState<Record<string, string[]>>(() => {
    try {
      return JSON.parse(readValueSync(STORED.boardStars) || "{}") ?? {};
    } catch {
      return {};
    }
  });
  const stars = Array.isArray(allStars[scope]) ? (allStars[scope] ?? []) : [];
  const toggle = (id: string) => {
    const next = { ...allStars, [scope]: stars.includes(id) ? stars.filter((x) => x !== id) : [...stars, id] };
    store(next);
    writeValueSync(STORED.boardStars, JSON.stringify(next));
  };
  const groups = dashboardGroups(filteredBoards(list.data?.dashboards ?? [], query, filter, stars));

  // The board on Início ("Use on Home", ADR 0135 §18) says so first on its line.
  const onHome = list.data?.homeDashboardId ?? null;
  const any = groups.workspace.length + groups.roles.length + groups.mine.length > 0;
  const first = list.data !== undefined && !list.data.dashboards.length;
  const look = useEmptyLook();
  const lodi = rightHandOf(useDirectory().agents);
  const { org } = useOrg();
  const openDm = useOpenDm();
  const row = (board: DashboardSummary) => (
    <View style={{ flexDirection: "row", alignItems: "center" }} key={board.id}>
      <View style={{ flex: 1 }}>
        <BoardRow
          board={board}
          title={(stars.includes(board.id) ? "★ " : "") + board.title}
          sub={[
            board.id === onHome && t("dashboards.onHome"),
            board.id === list.data?.defaultDashboardId && t("dashboards.workspaceDefault"),
          ]
            .filter(Boolean)
            .join(" · ")}
          onPress={() => router.push(boardHref(board.id))}
        />
      </View>
      <IconButton
        icon="star"
        label={t(stars.includes(board.id) ? "sidebarFavorites.remove" : "sidebarFavorites.add")}
        onPress={() => toggle(board.id)}
      />
    </View>
  );
  const group = (title: string, boards: DashboardSummary[]) =>
    boards.length > 0 ? (
      <View key={title}>
        <GroupedHeader>{title}</GroupedHeader>
        <GroupedList>{boards.map(row)}</GroupedList>
      </View>
    ) : null;
  return (
    <PushedLargeTitle
      title={t("dashboards.title")}
      {...(first ? {} : { actions: [{ icon: "plus", sf: "plus", label: t("dashboards.new"), onPress: openNewBoard }] })}
      grouped
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
    >
      <View style={styles.in}>
        <SearchField
          value={query}
          onChangeText={search}
          placeholder={t("mobile.tabs.search")}
          accessibilityLabel={t("mobile.tabs.search")}
        />
        <Segmented
          wide
          value={filter}
          items={["all", "stars", "mine", "shared"].map((key) => ({ key, label: t(`mobile.workspace.${key}`) }))}
          onChange={setFilter}
        />
        <GroupedList>
          <BoardRow
            board={{ thumbs: list.data?.home?.thumbs ?? [] }}
            title={t("dashboards.home")}
            onPress={() => router.push(boardHref(HOME))}
          />
        </GroupedList>
        {list.isLoading ? (
          // Loading: the rows' own shape, never a spinner.
          <SkeletonList rows={4} />
        ) : list.isError && !list.data ? (
          <LoadFailed onRetry={() => void list.refetch()} />
        ) : any ? (
          <>
            {group(t("dashboards.groups.workspace"), groups.workspace)}
            {group(t("dashboards.groups.roles"), groups.roles)}
            {group(t("dashboards.groups.mine"), groups.mine)}
          </>
        ) : first ? (
          <EmptyState
            size="page"
            agent={look}
            title={t("dashboards.first.title")}
            subtitle={t("dashboards.first.text")}
            action={
              <View style={styles.firstActs}>
                <Button variant="primary" size="md" label={t("dashboards.new")} onPress={openNewBoard} />
                {lodi && mayAsk(org, lodi) ? (
                  <Button
                    variant="secondary"
                    size="md"
                    label={t("common.askAgent", agentGrammar(lodi.name))}
                    onPress={() => openDm({ agentId: lodi.id }, { compose: true, text: t("dashboards.first.ask") })}
                  />
                ) : null}
              </View>
            }
          />
        ) : null}
      </View>
    </PushedLargeTitle>
  );
}

const styles = StyleSheet.create({
  in: { paddingHorizontal: 16, paddingTop: 4 },
  // Two buttons that wrap to a second line before they leave the screen.
  firstActs: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8, flexShrink: 1 },
});
