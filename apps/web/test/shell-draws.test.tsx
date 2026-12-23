import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup } from "@testing-library/react";
import { createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";
import { countDraws } from "./renders";

/**
 * Around the page: the workspace's providers, and what is mounted on every page to open later (dialogs, islands,
 * banners). Going from a page to another is none of their business, and each one drawn costs on every navigation. Not
 * here: `CallOverlays`, which the calls tell of the conversation on screen, so its small window steps aside for it.
 */
const SHELL = [
  "Workspace",
  "Shell",
  "Sidebar",
  "CommandMenu",
  "LodiCursor",
  "LeaveChannelDialog",
  "ReconnectPill",
  "NavScrim",
  "ShellBar",
  "ConfirmEmailBanner",
  "InvitedBanner",
  "HoldBannerInTurn",
  "HoldBanner",
  "OutageNotices",
  "PushOpens",
  "NoticeIsland",
  "Arrival",
  "WereAt",
  "FeedbackHost",
  "SupportChatHost",
  "ServerUpdateNotice",
  "RealtimeProvider",
  "NavDrawerProvider",
  "ArtifactViewerProvider",
  "InviteDialogProvider",
  "RemoveMemberProvider",
  "DeleteAgentProvider",
  "AppStoreProvider",
  "ConnectAiProvider",
  "NewAgentProvider",
  "ComputerDialogProvider",
  "DetailsHost",
  "AgentBrainPanelHost",
  "OrgProvider",
];

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

test("going to another page draws nothing of the shell around it", async () => {
  const app = await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(seedState()) });
  await settle(12);
  const channel = async (channelId: string) => {
    await act(() => app.router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId } }));
    await settle(10);
  };
  await channel(ENG_ID);
  await channel(GENERAL_ID);
  const draws = countDraws(app.container);
  const drawn = () => Object.fromEntries(SHELL.flatMap((name) => (draws.of(name) ? [[name, draws.of(name)]] : [])));
  await channel(ENG_ID);
  expect(drawn()).toEqual({});
  draws.forget();
  await act(() => app.router.navigate({ to: "/org/$orgId/drive", params: { orgId: ORG_ID } }));
  await settle(10);
  expect(drawn()).toEqual({});
});
