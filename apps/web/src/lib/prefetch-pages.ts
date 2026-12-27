import {
  type Agent,
  type ApiClient,
  type AuthConfig,
  agentAccessQuery,
  agentDetailQuery,
  agentReposQuery,
  agentSkillsQuery,
  aiAccountsQuery,
  artifactBlobQuery,
  artifactListQuery,
  artifactQuery,
  calendarQuery,
  composioUsageQuery,
  dashboardListQuery,
  dashboardQuery,
  driveFoldersQuery,
  integrationAppsQuery,
  issueColumnsQuery,
  issueListQuery,
  issueProjectsQuery,
  issueQuery,
  issueSprintsQuery,
  issueViewsQuery,
  keys,
  type Me,
  missionListQuery,
  notificationListQuery,
  planUsageQuery,
  threadListQuery,
  usageOverviewQuery,
  wikiPageQuery,
  wikiTreeQuery,
} from "@agenteschat/client";
import { ownsAgentMe } from "@agenteschat/client/lib/agent-owner";
import { editsAgent, managesAgent, seesDetails } from "@agenteschat/client/lib/audience";
import { startOfDay } from "@agenteschat/client/lib/calendar";
import { isPreviewImage, previewKind } from "@agenteschat/client/lib/files";
import type { membershipIn } from "@agenteschat/client/lib/guards";
import { tasksOpenOn } from "@agenteschat/client/lib/issue-views";
import type { InboxFilter } from "@agenteschat/client/lib/notifications";
import { can } from "@agenteschat/client/lib/permissions";
import { readsMemoryOf } from "@agenteschat/client/lib/personal-agents";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { localeInfo } from "@agenteschat/i18n/locale";
import { matchesNow, PHONE_QUERY } from "@agenteschat/ui";
import type { QueryClient } from "@tanstack/react-query";
import { preloadArtifactViewer } from "@/components/artifacts/viewer-context";
import { askLiveState } from "@/components/live/state-ahead";
import { savedLocale } from "@/i18n";
import { ahead } from "@/lib/ahead";
import type { CalendarSearch } from "@/lib/calendar-search";
import { type AgentTab, shownAgentTab } from "@/lib/hub-tabs";
import { pdfJs } from "@/lib/pdf";
import { preloadAgentTab } from "@/pages/agent/tab-code";
import {
  calendarDays,
  calendarOpensOn,
  calendarViewKey,
  driveFilters,
  inboxOpensOn,
  inboxReads,
  MISSIONS_ACTIVE,
  MISSIONS_WAITING_YOU,
  threadsOpenOn,
} from "@/pages/opens-on";
import { preloadDevicePage, preloadSettingsSection } from "@/pages/settings-code";
import { openedSection, type SettingsSection } from "@/pages/settings-sections";
import type { ThreadsTab } from "@/pages/thread-tabs";

/**
 * What a page of the workspace opens with, asked for by its route's loader: on its link's hover or focus, and on the
 * click beside the page's code instead of after it. The same queries as the page's own hooks, so the page finds them
 * fresh or on their way and asks for nothing twice. Only the lists its first screen draws from: what the shell already
 * reads (the people, the channels, the counts: `prefetchShell`) isn't here. Reads alone: none marks anything as seen.
 */
interface Ask {
  context: { queryClient: QueryClient; api: ApiClient; membership?: ReturnType<typeof membershipIn> };
  params: { orgId: string };
  cause: "preload" | "enter" | "stay";
}

type Membership = NonNullable<Ask["context"]["membership"]>;

/**
 * What `ask` returns is the code of the part of the page that opens (an agent's tab, a section of the settings), never
 * a read: the route waits for it as for the page's own, so both draw at once instead of a placeholder in between.
 */
function opening<Code>(
  { context, params, cause }: Ask,
  ask: (qc: QueryClient, api: ApiClient, orgId: string, org: Membership) => Code,
): Code | undefined {
  // The page is open already and only its address changed: it asks for what it needs itself.
  if (cause === "stay") return;
  // Not a member, or a suspended workspace: its screen says so, and no page opens.
  if (!context.membership || context.membership.standing?.state === "suspended") return;
  return ask(context.queryClient, context.api, params.orgId, context.membership);
}

export const prefetchThreads = (route: Ask, search: { tab?: ThreadsTab; channel?: string }) =>
  opening(route, (qc, api, orgId) => {
    void qc.prefetchInfiniteQuery(ahead(threadListQuery(api, orgId, threadsOpenOn(search))));
  });

export const prefetchMissions = (route: Ask) =>
  opening(route, (qc, api, orgId) => {
    void qc.prefetchQuery(ahead(missionListQuery(api, orgId, { status: "open" })));
    void qc.prefetchQuery(ahead(missionListQuery(api, orgId, { status: "closed" })));
  });

export const prefetchTasks = (route: Ask, search: { project?: string; view?: string; scope?: "mine" }) =>
  opening(route, (qc, api, orgId) => {
    // The view that opens says which tasks: known at once where this device has the views, else once they are read.
    const views = issueViewsQuery(api, orgId);
    const tasks = () => {
      const { project, github, assignedToMe } = tasksOpenOn(qc.getQueryData(views.queryKey) ?? [], search);
      // The same lists the page reads: everyone's, unless a link asks for mine alone, and mine where the view does.
      const mine = search.scope === "mine";
      if (!mine) void qc.prefetchQuery(ahead(issueListQuery(api, orgId, github, project)));
      if (mine || assignedToMe) void qc.prefetchQuery(ahead(issueListQuery(api, orgId, github, project, true)));
    };
    const known = qc.getQueryData(views.queryKey) !== undefined;
    if (known) tasks();
    void qc.prefetchQuery(ahead(views)).then(() => known || tasks());
    void qc.prefetchQuery(ahead(issueColumnsQuery(api, orgId)));
    void qc.prefetchQuery(ahead(issueProjectsQuery(api, orgId)));
    void qc.prefetchQuery(ahead(issueSprintsQuery(api, orgId)));
  });

export const prefetchDrive = (route: Ask, search: { folder?: string; in?: string; artifact?: string; v?: number }) =>
  opening(route, (qc, api, orgId) => {
    const filters = driveFilters({ folder: search.folder ?? null, channelIds: search.in ? [search.in] : [] });
    void qc.prefetchInfiniteQuery(ahead(artifactListQuery(api, orgId, filters)));
    void qc.prefetchQuery(ahead(driveFoldersQuery(api, orgId)));
    // A shared link's file, over the Drive: the viewer, and what draws it once its type is known.
    if (!search.artifact) return;
    preloadArtifactViewer();
    const file = artifactQuery(api, orgId, search.artifact, search.v);
    void qc.prefetchQuery(ahead(file)).then(() => {
      const shown = qc.getQueryData(file.queryKey);
      if (shown?.content.kind !== "file") return;
      if (previewKind(shown.content.contentType, shown.content.name) === "pdf")
        void pdfJs.load().catch(() => undefined);
      // Its bytes only for a page that opens: they are the whole picture, too much for passing over a link.
      else if (route.cause === "enter" && isPreviewImage(shown.content))
        void qc.prefetchQuery(ahead(artifactBlobQuery(api, orgId, shown.id, shown.shownVersion)));
    });
  });

export const prefetchCalendar = (route: Ask, search: CalendarSearch) =>
  opening(route, (qc, api, orgId) => {
    const userId = qc.getQueryData<Me | null>(keys.me)?.user.id;
    if (!userId) return;
    const { view, focus } = calendarOpensOn(search, calendarViewKey(orgId, userId), startOfDay(new Date()));
    const { from, to } = calendarDays(view, focus, matchesNow(PHONE_QUERY), localeInfo(savedLocale()).weekStart);
    void qc.prefetchQuery(ahead(calendarQuery(api, orgId, from.toISOString(), to.toISOString())));
  });

export const prefetchInbox = (
  route: Ask,
  search: {
    view?: "threads";
    tab?: ThreadsTab;
    channel?: string;
    open?: string;
    filter?: InboxFilter;
    scope?: string;
    approval?: string;
    agent?: string;
  },
) => {
  if (search.view === "threads") return prefetchThreads(route, search);
  // One notification, opened where it belongs: another page's reads.
  if (search.open) return;
  opening(route, (qc, api, orgId) => {
    const list = inboxReads(inboxOpensOn(search), search.scope ?? "");
    void qc.prefetchInfiniteQuery(ahead(notificationListQuery(api, orgId, ...list)));
  });
};

/** Home waits for these before it says anything is or isn't waiting (`HomePage`); its other tiles come as they do. */
export const prefetchHome = (route: Ask) =>
  opening(route, (qc, api, orgId) => {
    void qc.prefetchInfiniteQuery(ahead(notificationListQuery(api, orgId, "waiting")));
    void qc.prefetchInfiniteQuery(ahead(notificationListQuery(api, orgId, "all")));
    void qc.prefetchQuery(ahead(missionListQuery(api, orgId, MISSIONS_WAITING_YOU)));
    void qc.prefetchQuery(ahead(missionListQuery(api, orgId, MISSIONS_ACTIVE)));
  });

/**
 * An agent's page: its tab's code and what every tab reads of it. Nothing for an agent this person sees only the card
 * of, or one not in their list; an admin's view of someone else's personal agent reads its details alone, never what
 * it uses (ADR 0283 §2).
 */
export const prefetchAgent = (route: Ask, agentId: string, tab: AgentTab = "overview") =>
  opening(route, (qc, api, orgId, org) => {
    const agent = qc.getQueryData<Agent[]>(keys.agents(orgId))?.find((a) => a.id === agentId);
    if (!agent || !seesDetails(agent)) return;
    const code = preloadAgentTab(shownAgentTab(tab, undefined, isPersonal(org)), Boolean(agent.external));
    void qc.prefetchQuery(ahead(agentDetailQuery(api, orgId, agentId)));
    const userId = qc.getQueryData<Me | null>(keys.me)?.user.id;
    if (!readsMemoryOf(agent, userId)) return code;
    void qc.prefetchQuery(ahead(agentAccessQuery(api, orgId, agentId)));
    // AppsCard also lists revocable accounts without scopes for owners, editors and connector managers.
    if (managesAgent(agent) || editsAgent(agent) || ownsAgentMe(agent, userId) || can(org, "manage_connectors"))
      void qc.prefetchQuery(ahead(agentAccessQuery(api, orgId, agentId, true)));
    void qc.prefetchQuery(ahead(agentReposQuery(api, orgId, agentId)));
    void qc.prefetchQuery(ahead(agentSkillsQuery(api, orgId, agentId)));
    return code;
  });

export const prefetchTask = (route: Ask, number: number) =>
  opening(route, (qc, api, orgId) => {
    if (Number.isSafeInteger(number) && number > 0) void qc.prefetchQuery(ahead(issueQuery(api, orgId, number)));
    void qc.prefetchQuery(ahead(issueColumnsQuery(api, orgId)));
  });

export const prefetchWiki = (route: Ask, slug?: string) =>
  opening(route, (qc, api, orgId) => {
    void qc.prefetchQuery(ahead(wikiTreeQuery(api, orgId)));
    if (slug) void qc.prefetchQuery(ahead(wikiPageQuery(api, orgId, slug)));
  });

export const prefetchDashboard = (route: Ask, dashboardId: string) =>
  opening(route, (qc, api, orgId) => {
    void qc.prefetchQuery(ahead(dashboardQuery(api, orgId, dashboardId)));
    void qc.prefetchQuery(ahead(dashboardListQuery(api, orgId)));
  });

/** A file's own page (a document, a sheet, a deck, a canvas): what it is and its content, unless a saved version opens. */
export const prefetchFile = (route: Ask, fileId: string, version?: number) =>
  opening(route, (qc, api, orgId) => {
    void qc.prefetchQuery(ahead(artifactQuery(api, orgId, fileId)));
    const me = qc.getQueryData<Me | null>(keys.me)?.user.id;
    if (version === undefined && me) askLiveState(api, me, orgId, fileId);
  });

/**
 * The settings: the code of the section that opens, beside the page's own, and its lists where it has them. `search`:
 * the part of Uso the address opens; only its usage tab reads the workspace's month.
 */
export const prefetchSettings = (
  route: Ask,
  section?: SettingsSection,
  search: { tab?: unknown; person?: unknown } = {},
) =>
  opening(route, (qc, api, orgId, org) => {
    const opens = openedSection(section, org, qc.getQueryData<AuthConfig>(keys.authConfig));
    const code = preloadSettingsSection(opens);
    if (opens === "integrations") void qc.prefetchQuery(ahead(integrationAppsQuery(api, orgId)));
    if (opens === "usage") {
      void qc.prefetchQuery(ahead(aiAccountsQuery(api, orgId)));
      void qc.prefetchQuery(ahead(planUsageQuery(api, orgId)));
      void qc.prefetchQuery(ahead(composioUsageQuery(api, orgId)));
      if (search.tab === "usage" && !search.person) void qc.prefetchQuery(ahead(usageOverviewQuery(api, orgId)));
    }
    return code;
  });

/** One device's page, under Devices. */
export const prefetchDevice = (route: Ask) => opening(route, () => preloadDevicePage());
