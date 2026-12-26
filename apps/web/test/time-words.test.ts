import { expect, test } from "bun:test";
import { join } from "node:path";
// @ts-expect-error: @babel/core ships no types (the build's React compiler brings it), and the parse is walked untyped
import { transformAsync } from "@babel/core";
import compiler from "babel-plugin-react-compiler";
import { clockReads, movedReads } from "./compiler-reads";

const SRC = join(import.meta.dir, "../src");

/**
 * The clock read as something draws, with the time not named, and why nobody reads a wrong word for it: each by its
 * file, its component or hook and what it calls, with how many times. A new one names its time instead (`useAgo`,
 * `useTimeWords`, `useTimed`, `useNow`, `useDay`), or says here which of these it is.
 */
const UNNAMED: Record<string, Record<string, number>> = {
  // Where something starts from, or a choice made once as it opens.
  start: {
    "apps/web/src/calls/CallProvider.tsx CallProvider Date.now()": 1,
    "apps/web/src/calls/MemberCamera.tsx MemberCamera Date.now()": 1,
    "apps/web/src/components/ConnectAi.tsx ConnectAiFlow bestHave": 2,
    "apps/web/src/components/EventWebhookSetup.tsx EventWebhookSetup Date.now()": 1,
    "apps/web/src/components/PeopleUsage.tsx PeopleView usagePeriod": 1,
    "apps/web/src/components/Sidebar.tsx GroupHeading Date.now()": 1,
    "apps/web/src/components/artifacts/Mermaid.tsx useMermaid mermaidDrawable": 1,
    "apps/web/src/components/computer/facts.ts useOpensComputer entryState": 1,
    "apps/web/src/components/desktop/DesktopView.tsx DesktopView Date.now()": 1,
    "apps/web/src/components/invite/Arrival.tsx useArrival Date.now()": 1,
    "apps/web/src/components/missions/MissionFiles.tsx MissionFilesPanel new Date()": 1,
    "apps/web/src/hooks/usePresence.ts useAgentPresenceWithWork agentWork": 1,
    "apps/web/src/lib/first-delivery.ts useFirstDelivery Date.now()": 1,
    "apps/web/src/lib/paid-return.ts usePaidMoment Date.now()": 1,
    "apps/web/src/pages/ChannelPage.tsx ChannelView Date.now()": 3,
    "apps/web/src/pages/ChannelPage.tsx MessageRow Date.now()": 2,
    "apps/web/src/pages/ChannelPage.tsx RunBlock liveMessageOf": 1,
    "apps/web/src/pages/InboxReminders.tsx InboxReminders new Date()": 1,
    "packages/client/src/api/queries.ts useBoot readBoot": 1,
    "packages/client/src/api/queries.ts useGitHubCardSettings Date.now()": 1,
    "packages/ui/src/components/DetailsDialog.tsx DetailsDialog Date.now()": 1,
  },
  // Its own timer draws it again at that moment, and the time is read then, never kept.
  timer: {
    "apps/web/src/calls/CallTile.tsx useUntil Date.now()": 1,
    "apps/web/src/components/AccountSettings.tsx EmailDialog Date.now()": 1,
    "apps/web/src/components/DeleteWorkspace.tsx DeletionProofField Date.now()": 1,
    "apps/web/src/components/DeleteWorkspace.tsx useDeletionProof signedInOnThisMacLately": 1,
    "apps/web/src/components/RequestCard.tsx useExpired Date.now()": 1,
    "apps/web/src/components/devices/ConnectPhone.tsx CableSteps Date.now()": 2,
    "apps/web/src/components/live/spreadsheet/Spreadsheet.tsx Spreadsheet Date.now()": 1,
    "apps/web/src/components/live/spreadsheet/presence.tsx useSheetPeers Date.now()": 1,
    "apps/web/src/pages/InvitePage.tsx CodeField Date.now()": 1,
    "packages/client/src/browser/handoffs.ts useBrowserStuck Date.now()": 1,
    "packages/client/src/desktop/index.ts useBrowserScreen Date.now()": 1,
    "packages/client/src/lib/devices.ts useIphoneRestart Date.now()": 1,
    "packages/client/src/lib/devices.ts useStalled Date.now()": 1,
    "packages/client/src/lib/site-icons.ts useSiteIconRetry Date.now()": 1,
  },
  // The server says when it ends (an approval, a request, a poll), or its list is read again then (a status).
  server: {
    "apps/web/src/components/ActionCard.tsx AgentProposalCardView proposalLines": 1,
    "apps/web/src/components/ActionCard.tsx AgentProposalCardView proposalStatus": 1,
    "apps/web/src/components/ApprovalAsk.tsx ApprovalDecided approvalLine": 1,
    "apps/web/src/components/ApprovalAsk.tsx ApprovalGroupAsk approvalLine": 2,
    "apps/web/src/components/ApprovalAsk.tsx ApprovalGroupAsk approveAllPartial": 1,
    "apps/web/src/components/ApprovalAsk.tsx ApprovalGroupAsk approveAllScope": 1,
    "apps/web/src/components/ApprovalItem.tsx ApprovalGroupMore approveAlwaysKinds": 1,
    "apps/web/src/components/ApprovalRead.tsx ApprovalRead approvalLine": 1,
    "apps/web/src/components/Presence.tsx AgentAuthorStatus liveLine": 1,
    "apps/web/src/components/RightHandApprovalsCard.tsx Digest digestCounts": 1,
    "apps/web/src/components/RightHandApprovalsCard.tsx Digest digestGroups": 1,
    "apps/web/src/components/blocks/PollCard.tsx PollCard pollIsOpen": 1,
    "apps/web/src/components/browser/BrowserHandoffCard.tsx BrowserHandoffCard isWaitingHandoff": 1,
    "apps/web/src/components/computer/ComputerDialog.tsx ComputerStage isWaitingHandoff": 1,
    // Asked again on its page's poll and as the computer's row moves, which is what a computer still joining waits on.
    "apps/web/src/components/ai/ConnectAiSteps.tsx usePlanGates withHomeComputer": 1,
    "apps/web/src/hooks/usePresence.ts useAgentPresenceWithWork liveLine": 1,
    // The map is read again as pages and agents move, and its drawing laid out anew only then.
    "apps/web/src/components/wiki/WikiScene.tsx WikiSceneView buildWikiScene": 1,
    "apps/web/src/hooks/usePresence.ts usePersonPresence liveLine": 1,
    "apps/web/src/pages/ApprovalsPage.tsx ApprovalDetailsDialog approvalLines": 1,
    "apps/web/src/pages/ApprovalsPage.tsx ApprovalLinesProvider approvalLines": 1,
    "apps/web/src/pages/ApprovalsPage.tsx ApproveAll approveAllScope": 1,
    "apps/web/src/pages/ApprovalsPage.tsx ApproveAllByAgent approveAllByAgent": 1,
    "apps/web/src/pages/ApprovalsPage.tsx usePhase Date.now()": 1,
    "apps/web/src/pages/ChannelPage.tsx MessageApproval asOfNow": 2,
    "apps/web/src/pages/agent/ComputerNow.tsx ComputerNow isWaitingHandoff": 1,
    "packages/client/src/lib/message-approval.ts useMessageApproval Date.now()": 1,
    // The time only starts a direct call's clock, once, and each is asked again as the call or its room moves.
    "apps/web/src/calls/CallProvider.tsx CallProvider callSeats": 1,
    "apps/web/src/calls/CallStage.tsx useCallSeats callSeats": 1,
    "apps/web/src/calls/ConversationCall.tsx ConversationCall seatedIn": 1,
    "apps/web/src/calls/GuestCalls.tsx GuestCalls seatedIn": 1,
    // Each sets a timer for the moment what it shows ends.
    "packages/client/src/browser/captcha-view.ts useCaptchaFor captchaShownFor": 1,
    "packages/client/src/browser/captcha-view.ts useCaptchaPlaces captchaShownFor": 1,
    "packages/client/src/lib/conversation-waits.ts useConversationWaits Date.now()": 1,
  },
  // A date days away, or words the time only gives a year, a zone or a rule's start.
  far: {
    // The recap offers this for a week. The server decides at connection, and the card checks again on focus.
    "packages/client/src/calls/meeting-google.ts useMeetingGoogleOffer Date.now()": 1,
    "apps/web/src/calls/CallStage.tsx useVoiceBackOn new Date()": 1,
    "apps/web/src/chat/ChatVoice.tsx ChatVoice voiceExpired": 1,
    "apps/web/src/components/Audit.tsx AuditPanel auditReason": 1,
    "apps/web/src/components/Audit.tsx AuditSection auditSubLine": 1,
    "apps/web/src/components/ConnectRoutine.tsx RoutineOfferRow new Date()": 1,
    "apps/web/src/components/ConnectRoutine.tsx RoutineOfferRow todayYmd": 1,
    "apps/web/src/components/ConnectorDialog.tsx RoutineRow new Date()": 2,
    "apps/web/src/components/DeleteAccount.tsx DeleteAccountDialog accountDeletionLines": 1,
    "apps/web/src/components/DeleteAccount.tsx DeleteAccountDialog workspaceNotes": 1,
    "apps/web/src/components/DesktopMenus.tsx useDesktopOrgs workspaceNotes": 1,
    "apps/web/src/components/Sidebar.tsx MenuWorkspaces workspaceNotes": 1,
    "apps/web/src/components/Standing.tsx AccountDeletingScreen Date.now()": 1,
    "apps/web/src/components/Standing.tsx AccountDeletingScreen accountDeletingText": 1,
    "apps/web/src/components/Standing.tsx Deleting Date.now()": 1,
    "apps/web/src/components/Standing.tsx Deleting deletingText": 1,
    "apps/web/src/components/Standing.tsx Deleting restorable": 1,
    "apps/web/src/components/Standing.tsx OtherWorkspaces workspaceNotes": 1,
    "apps/web/src/components/TeamPlan.tsx TeamMapDialog proposedRoutineWhen": 2,
    "apps/web/src/components/TeamPlan.tsx TeamPlanBody proposedRoutineWhen": 1,
    "apps/web/src/components/calendar/EventCard.tsx EventCard new Date()": 1,
    "apps/web/src/components/calendar/EventRepeat.tsx CustomRepeatDialog new Date()": 2,
    "apps/web/src/components/new-agent/NewAgentDialog.tsx NewAgentDialog proposedRoutineWhen": 1,
    "apps/web/src/components/new-agent/ProposalReview.tsx RoutineDialog proposedRoutineWhen": 1,
    "apps/web/src/pages/AuthorizePage.tsx ConsentForm workspaceNotes": 1,
    "apps/web/src/pages/ConnectPage.tsx ConnectPage workspaceNotes": 1,
    "apps/web/src/pages/IssuesPage.tsx CardFacts sprintDates": 1,
    "apps/web/src/pages/IssuesPage.tsx IssuesBody sprintDates": 1,
    "apps/web/src/pages/RoutinesPage.tsx RoutineDialog new Date()": 1,
    "apps/web/src/pages/RoutinesPage.tsx RoutineDialog upcomingLabels": 1,
    "packages/ui/src/components/TimezoneSelect.tsx TimezoneSelect zoneOption": 1,
  },
  // Wrong only past midnight, until something new draws it: a time of yesterday said without its day.
  midnight: {
    "apps/web/src/components/ChatNotices.tsx SystemLine serverBody": 1,
    "apps/web/src/components/CommandMenu.tsx Palette new Date()": 1,
    "apps/web/src/components/ConsultationDialog.tsx ConsultationDialog consultChoiceLabel": 1,
    "apps/web/src/components/RightHandCards.tsx OpenPageCardView openPageWords": 1,
    "apps/web/src/components/RightHandCards.tsx RuleChoiceCardView ruleChoiceQuestion": 1,
    "apps/web/src/components/Sidebar.tsx useLastLine previewBody": 1,
    "apps/web/src/components/Sky.tsx ChannelWelcome new Date()": 1,
    "apps/web/src/components/StretchCard.tsx StretchCardView clockAt": 1,
    "apps/web/src/components/UsagePauseCard.tsx UsagePauseCardView clockAt": 1,
    "apps/web/src/components/UsagePauseCard.tsx UsagePauseCardView usagePauseText": 1,
    "apps/web/src/components/ai/AiAccounts.tsx AccountNotes signInNote": 1,
    "apps/web/src/components/calendar/EventForm.tsx When new Date()": 2,
    "apps/web/src/pages/ChannelPage.tsx ChannelView todayStart": 1,
    "apps/web/src/pages/ChannelPage.tsx MessageRow serverBody": 1,
    "apps/web/src/pages/HomePage.tsx InboxRow latestText": 1,
    "apps/web/src/pages/HomePage.tsx RecentRow previewBody": 2,
    "apps/web/src/pages/InboxSaved.tsx SavedRow latestText": 1,
    "apps/web/src/pages/NotificationsPage.tsx InboxItemRow itemWords": 1,
    "apps/web/src/pages/NotificationsPage.tsx InboxRead itemWords": 1,
    "apps/web/src/pages/NotificationsPage.tsx InboxRow itemWords": 1,
    "apps/web/src/pages/ThreadsPage.tsx ThreadRow previewBody": 1,
    "apps/web/src/pages/UnreadsPage.tsx UnreadConversation previewBody": 1,
    "apps/web/src/pages/onboarding/CelebrateStep.tsx TeamWelcome new Date()": 1,
  },
};

/**
 * "2 min ago" moves on by itself. The build keeps the answer of a call for as long as what it is given is the same
 * (React Compiler), so a component that says it without the time says for good what it first did. The other tests run
 * the app without the compiler and can't see it.
 */
test("nothing drawn reads the clock without naming the time, but what is listed with why", async () => {
  const listed = Object.assign({}, ...Object.values(UNNAMED));
  const found: Record<string, number> = {};
  for (const { file, inside, call } of await clockReads()) {
    const read = `${file} ${inside} ${call}`;
    found[read] = (found[read] ?? 0) + 1;
  }
  expect(found).toEqual(listed);
}, 60_000);

/**
 * `const was = held` with `held` a module's variable: the build puts `held` where `was` is used, once it may hold
 * something else (the focus went back to nothing). A function that answers it is read where it stands.
 */
test("no component or hook copies a module's variable by its name", async () => {
  expect(await movedReads()).toEqual([]);
}, 60_000);

test("the build still has those words depend on the time", async () => {
  const filename = join(SRC, "hooks/useAgo.ts");
  const built = await transformAsync(await Bun.file(filename).text(), {
    filename,
    configFile: false,
    babelrc: false,
    parserOpts: { plugins: ["typescript"] },
    plugins: [[compiler, { panicThreshold: "none" }]],
  });
  // What it keeps is made again as `now` moves: it leaves out, in silence, what isn't used inside.
  expect(built?.code).toMatch(/!== now\b/);
});
