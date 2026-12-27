import type { PubSub, ScreenKind } from "@agenteschat/adapters";
import {
  and,
  type Database,
  desc,
  type Executor,
  eq,
  getTableColumns,
  gt,
  gte,
  inArray,
  isNull,
  like,
  lte,
  ne,
  or,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import { decidableBySql } from "./approvals";
import { UUID } from "./authority";
import { isConfidential } from "./confidential";
import { NotFoundError, ValidationError } from "./errors";
import { publishUserEvent } from "./events";
import { wordsGone } from "./forwarded";
import { setInboxReads } from "./inbox-reads";
import { queueLiveActivity, withLiveActivity } from "./live-activity-queue";
import { type PreviewMeta, readableBody, snippetOf } from "./message-preview";
import type { Message } from "./messages";
import { unsuspendedMember } from "./moderation-guards";
import { noticePrefsOf, notificationAlertsOn, readNoticePrefs } from "./notice-prefs";
import { listMemberships, requirePermission } from "./organizations";
import { enqueuePush, mayHavePushDevice, planResetAhead, pushWorthy } from "./push";
import { routinePlanWaits } from "./routine-plan-waits";
import { supportNoticeVisible } from "./support-visibility";
import type { ApprovalOrigin } from "./tools/run-policy";

const { channels, messages, notifications, organizationMembers, routines, threads } = schema;

/**
 * In-app notifications: one inbox per person per organization.
 *
 * - People only: agents are never recipients, and nobody is notified of
 *   their own action.
 * - Grouping: while an unread, not-done row of the same `(user, groupKey)`
 *   exists, a new event of a merging kind (thread replies, issue comments,
 *   reactions) merges into it. Other kinds are one row per event, and the
 *   same `groupKey` twice is a no-op (jobs may run more than once).
 * - Realtime goes to the recipient only (`userTopic`, cross-replica):
 *   `notification.upserted`, `notification.removed`, `notification.counts`.
 * - Auto-resolve: the source closed (question answered, approval decided,
 *   issue unassigned) sets `done_at` and emits `removed`.
 * - Push (ADR 0035): the first event of a group of a pushing kind enqueues
 *   `push.send` for the person's phones (`push.ts`).
 */

export const NOTIFICATION_KINDS = [
  "mention",
  "thread_reply",
  "dm",
  /**
   * An agent answered the person behind its run (ADR 0071): merged per conversation (`agentReplyGroup`), resolved
   * when they read it there. So someone can close the tab while an agent works and still hear when it's done.
   */
  "agent_reply",
  "agent_question",
  "issue_assigned",
  "issue_comment",
  "issue_status",
  "approval",
  "mission_finished",
  "mission_stopped",
  "routine_finished",
  "routine_failed",
  /**
   * A conversation run failed for good (ADR 0097): the person accountable for it, else the agent's owner, once per
   * agent and conversation, its coded reason in `latest.reason`. Resolved by the agent's next good run there.
   */
  "run_failed",
  /** A routine paused itself (its reason in `latest.reason`), ADR 0053. */
  "routine_paused",
  /**
   * A routine's script, written and proved by its agent, now does its scheduled firings (ADR 0317): the routine's
   * creator, once per script, `latest.text` what it does. Inbox only, opening the routine.
   */
  "routine_script",
  /** A routine waits for its computer (once per outage), ADR 0053. */
  "routine_stalled",
  /**
   * A routine named an agent its creator can't talk to (`reach.ts`): the agent's owner, once per routine
   * and agent, `source.agentId` the agent, opening the message.
   */
  "agent_unreached",
  /** A routine's run waits for its agent's plan to reset (once per outage, like `routine_stalled`). */
  "routine_waiting_plan",
  /**
   * An agent's work waited a day on its plan's limit and the plan never said when it resets (the agent's owner,
   * once per wait): `latest.title` the plan's name, `source.label` the agent's.
   */
  "plan_reset_unknown",
  /**
   * An agent's work stopped on its monthly budget (`budget-pause.ts`): who manages it, its owner and the person behind
   * the work, once per agent, month and budget. `source.agentId` the agent, its name in `label`, `channelId` /
   * `threadId` the conversation the work started from; `latest.percent` the budget used, `latest.text` the line in
   * the person's language (the push). Waiting; done once its budget changes or a new month lets it go on.
   */
  "budget_paused",
  /**
   * An agent back from its plan or budget skipped catch-ups that looked handled (ADR 0136): its owner, one row per line
   * (`count` the conversations they can read), opening the latest skipped note. Inbox only (no category, no push).
   */
  "catch_up_closed",
  /**
   * The person who asked, when the agent skipped their catch-up crediting someone else (ADR 0136): `latest.reason`
   * `solved` or `task_canceled`, `latest.title` who, `source.label` the conversation. Inbox only, opening the note
   * with "Responder mesmo assim".
   */
  "catch_up_closed_asker",
  "reaction",
  "machine_connected",
  /** An agent needs a person in its browser (ADR 0040 §6). */
  "browser_handoff",
  /** An agent waits for a secret only that person can give (ADR 0027): `latest.title` its name, `text` its purpose. */
  "secret_request",
  /**
   * The workspace was held, suspended or restored, with the notice shown (owners and admins, ADR 0056 §8), or on
   * agentes.chat Cloud one of its agents was held (`statusTo: "agent_hold"`, also its responsible person, §9).
   */
  "org_standing",
  /** The workspace's own computer is ready (owners, ADR 0056 §10). */
  "computer_ready",
  /**
   * Someone asks to join through the invitation link (owners and admins, ADR 0068): waiting, one row per workspace
   * merging the burst, `latest.title` the newest name and `latest.names` the first ones, `source.label` the
   * workspace's. No actor: the person isn't a member. Never their note.
   */
  "join_request",
  /**
   * Someone accepted the email invitation this person sent (ADR 0090): one row per person who joined, the person as
   * actor, `latest.title` their name, `source.label` the workspace's. Inbox only (no category, so never a push).
   */
  "invitation_accepted",
  /**
   * The workspace used its Composio calls for the month (`COMPOSIO_CALLS_PER_MONTH`, ADR 0107 §7): who manages its
   * connectors hears it once that month, `latest.title` the month (`2026-11`) and `latest.calls` the cap.
   */
  "composio_limit",
  /**
   * Past its platform AI for the month, the workspace's own AI key refused the small model that decides in its place
   * (ADR 0079 amendment of 2026-12-16): who manages billing or AI keys hears it once that month, the model in
   * `source.label`, the month in `latest.title`, the provider's reason in `latest.text`. Inbox only (no category, so
   * never a push).
   */
  "platform_ai_refused",
  /**
   * An agent's owner asks for one more browser profile for it (ADR 0110): the people who can grant profiles
   * (`manage_connectors`), one row per agent, `source.agentId` and its name in `source.label`. Waiting until seen.
   */
  "browser_profile_request",
  /**
   * A computer's workspace disk passed `DISK_WARN_USE`, then `DISK_LAST_USE`, in use (ADR 0115): who configures the
   * workspace hears it once each time it crosses one, `source.machineId` and its name in `source.label`,
   * `latest.diskUse` the share in use, `latest.diskFreeGb` what is left, `latest.storage` its own Cloud computer.
   */
  "computer_disk_full",
  /**
   * A computer's runner drives its Google Chrome (ADR 0133) and it has none: the person who connected it (else who
   * configures the workspace) hears it once each time it goes missing, `source.machineId` and its name in
   * `source.label`. Never for the Cloud's computers, whose operators get an error report instead.
   */
  "computer_no_chrome",
  /**
   * A computer's agents have had no internet for `NO_INTERNET_NOTICE_MS` with a run waiting (ADR 0237, amendment
   * 2026-12-10): a lent cause to who configures the workspace and the lender's owner, the computer's own cause to its
   * owner. One row per outage (`no_internet:<orgId>:<machineId>:<since>`), pushed at most once a day per person and
   * computer, `source.machineId` the computer cut
   * off (the lender for a lent cause) with its name in `source.label`, the cause in `latest.reason`, when it began in
   * `latest.since`. Done once nothing waits on its internet.
   */
  "agents_no_internet",
  /**
   * A computer the workspace's agents work on has been away `DOWN_NOTICE_MS` (ADR 0241): who configures the workspace
   * (and who connected one they brought) hears it once per outage. `source.machineId` and its name in `source.label`,
   * `latest.since` when the outage began, `latest.runs` the runs waiting for it and `latest.calls` the webhook calls
   * its agents' routines took since. Never for standby or a move. Inbox only (no category, no push, no email).
   */
  "computer_down",
  /** The same computer is back (ADR 0241): only to who heard it was down, with the same fields, then. Inbox only. */
  "computer_back",
  /**
   * Someone other than the agent's owner took control of its desktop (ADR 0059 §8): its owner, once a day per agent,
   * the person as actor, `source.agentId` and its name in `source.label`. Inbox only (no category, no push).
   */
  "desktop_taken",
  /**
   * Someone gave an agent a plan of this person's that isn't theirs (`use_others_plans`, ADR 0059 §3): the plan's
   * owner, one row per agent and account (`plan_lent:{accountId}:{agentId}`), the person as actor, `source.agentId` and
   * its name in `source.label`, `source.accountId`, the plan's name in `latest.plan`. Inbox only, with "Tirar de volta";
   * done once taken back.
   */
  "plan_lent",
  /**
   * The person's plan serves everyone in the workspace now (ADR 0059 §3, the `plans_serve_everyone` migration): one row
   * per account and computer (`plan_serves:{accountId}`), `source.accountId` and `source.machineId`, its name in
   * `latest.plan`. Inbox only, with "Mudar para Só eu"; done once its owner chooses who it serves.
   */
  "plan_serves",
  /**
   * A model an agent thinks with left its plan's live list (`droppedPlanModel`), so its turns run another one: the
   * agent's owner, once per agent and model (`planModelDroppedGroup`), the agent as actor, `source.agentId` and its
   * name in `source.label`, the model in `latest.title`, the plan's name in `latest.plan` and what it runs now in
   * `latest.nowModel`. Inbox only, with "Escolher outro modelo"; done once its model changes.
   */
  "plan_model_dropped",
  /**
   * A plan's weekly or monthly limit is almost full (`noticePlanNearLimit`): who connected it, once per limit and
   * renewal, the plan's name in `latest.plan`, its mark in `latest.provider`, and `latest.percent`, `latest.window` and
   * `latest.resetsAt`. Inbox only, opening their AI accounts; done once that limit has room again, its reset passed or
   * the plan is gone (`settlePlanNearLimits`).
   */
  "plan_near_limit",

  /**
   * An agent lost the plan someone else gave it (it left the computer, or its owner took it back) and thinks with its
   * owner's own sign-in again, which answers only its owner (ADR 0059 §3), so who may talk to it narrowed to its owner:
   * the agent's owner, one row per agent while unread (`audienceNarrowedGroup`), the agent as actor, `source.agentId`
   * and its name in `source.label`. Inbox only, opening its "Quem pode falar", so the change is never silent.
   */
  "audience_narrowed",
  /**
   * An AI app connected as the person created agents, routines, skills, memories or channels for them (ADR 0119):
   * one row per connection merging while unread, `latest.title` the app's name and `latest.created` how many of each
   * kind; `source.agentId` or `source.routineId` the newest one it opens. Inbox only.
   */
  "app_created",
  /**
   * A widget's alert condition was met (ADR 0135 §6): whoever turned its alert on hears what the agent saw, unread,
   * one row per widget merging while unread (`widget-alert:<widgetId>`), `source.widgetId`, `source.dashboardId`,
   * `source.agentId`, the widget's title in `source.label`, the agent's words in `latest.text`.
   */
  "widget_alert",
  /**
   * An alerts channel's rule named the person (ADR 0308): an integration's alert fired, reopened, resolved or repeated.
   * One row per alert and transition (`alert:<alertId>:<event>:<count>`), `source.threadId` the alert,
   * `source.label` its title, `latest.text` its content, `latest.reason` its severity, `latest.statusTo` the event.
   */
  "alert",
  /**
   * A widget stopped updating (ADR 0135 §6): its creator, once per failure streak (`widget-failed:<widgetId>`), the
   * coded reason in `latest.reason` (`agent_reported`: the agent's words in `latest.text`). Resolved by its next good
   * update. Inbox only.
   */
  "widget_failed",
  /**
   * An agent asks to show a board to more people (ADR 0135 §11): the person it was made for, waiting
   * (`dashboard-proposal:<dashboardId>`), `source.dashboardId`, `source.agentId`, the board's title in `source.label`,
   * the audience in `latest.statusTo` (`workspace` or `roles`, the roles' names in `latest.names`) and the agent's
   * reason in `latest.text`. Resolved by Publish or Keep only for me.
   */
  "dashboard_proposal",
  /**
   * An update of a skill from its link (`skill-updates.ts`), `source.skillId` and its name in `source.label`;
   * `latest.statusTo`: `updated` (who turned "Atualizar sozinha" on), `waiting` (it changes what runs: who manages
   * skills, waiting, the files in `latest.title`, resolved once applied or refused) or `failed` (once per reason, its
   * code in `latest.reason`) or `edited` (an agent changed a skill a person made: its author, the agents as actors,
   * one row while unread). Inbox only.
   */
  "skill_update",
  /**
   * Someone asked the team's right hand for a change only others may decide, and sent it to them ("Pedir a um
   * admin", ADR 0137): each person who may decide it, one row per proposal (`source.proposalId`, or `source.messageId`
   * for a new agent's card), `source.agentId` and its name in `label` the agent it changes, `latest.text` why.
   * Waiting; done once someone decides it.
   */
  "change_request",
  /**
   * Proposals wait on this person (`proposals-waiting`, one row per person): the agents that made them as actors.
   * Waiting; done once none is left for them to decide.
   */
  "proposal_waiting",
  /**
   * A person's monthly AI limit (ADR 0141), `source.userId` the person, `latest.statusTo` what happened: `warning`
   * (the person, at 80%), `reached` (who decides, with `limitUsd`, `limitFrom`, `runs` and the agent most used in
   * `title` with its `share`; `reached_notify` to the person when the limit only notifies), `request` (who decides,
   * waiting, with `raiseToUsd`: "Aumentar para US$ X este mês" or "Recusar"), `raised` or `refused` (the person,
   * from who answered). The person's own rows carry percentages only.
   */
  "usage_limit",
  /**
   * "Quem aprova por mim" (ADR 0139): the person chosen to cover someone hears it (`latest.statusTo` the mode,
   * `always` or `while_out`, and `latest.expiresAt` its end), and the covered person hears when the cover said no
   * (`declined`) or an admin ended it (`ended`). The covered person or who ended it is the actor. Inbox only.
   */
  "approval_cover",
  /**
   * The right hand approved a card for this person (ADR 0139 §2): one row a day while unread, `count` how many,
   * `latest.title` the newest one's agent, `source.agentId` the right hand (its name in `label`). Inbox only.
   */
  "right_hand_decided",
  /**
   * An agent applied a change it judged worth making (ADR 0219) to an agent this person looks after or to the
   * workspace's context: one row a day while unread, `count` how many, `latest.title` the newest change in a line,
   * `source.agentId` the agent that applied it, `source.proposalId` the newest change. Inbox only.
   */
  "proposal_applied",
  /**
   * The right hand stopped deciding for this person: three of its decisions undone in a week (ADR 0139 §2). Waiting
   * until they turn it back on, so it reaches their devices.
   */
  "right_hand_paused",
  /**
   * A computer ran a connect link this person made and asks to join (bring your own devices): its maker, waiting, one
   * row per request (`source.requestId`), the computer's name in `source.label`, the workspace's in `latest.title`
   * and its OS, address and rough location in `latest.text`. Done once let in or denied.
   */
  "device.join_request",
  /**
   * Bring your own devices, to a device's owner; for all three the agent is the actor, whom it works for is
   * `source.userId` (their first name in `latest.title`), the device is `source.machineId` (and `phoneId` for a phone)
   * with its name in `source.label`, and the run is `source.runId`.
   * `device.in_use`: someone else's agent is using it, once per run and device; what it does in `latest.text`. Stop
   * ends it (`POST …/devices/phones/{id}/stop`).
   */
  "device.in_use",
  /**
   * An agent asks to use the device for someone its rule leaves out: waiting, one per request
   * (`source.requestId`), the agent's reason in `latest.text`. Allow once, Always or No; done once answered.
   */
  "device.access_request",
  /** Someone else's agent waits for the device to be back or free, one per wait; done once the wait ends. */
  "device.waiting",
  /**
   * Someone needs a tool on this person's computer (`POST …/machines/{id}/access/ask`): its owner, waiting, one row per
   * computer and tool (`device-tool:<machineId>:<tool>`), the asker as actor, the computer in `source.machineId` with
   * its name in `source.label`, the tool in `latest.reason`. The row turns it on in one click; done once it is on.
   */
  "device.tool_request",
  /**
   * Someone needs a coding CLI installed on this person's computer (`POST …/machines/{id}/cli-install/ask`): as
   * `device.tool_request`, one row per computer and program (`device-cli:<machineId>:<tool>`), the program in
   * `latest.reason`. The row installs it in one click; done once the computer has it.
   */
  "device.cli_request",
  /**
   * An agent waits for a folder on this person's computer (`request_folder_access`): its owner, waiting, one row per
   * request (`device-folder:<requestId>`), the agent as actor, the computer in `source.machineId` with its name in
   * `source.label`, the folder in `latest.title` and the agent's reason in `latest.text`. The person answers it on the
   * computer itself (folders are never granted from the server), so the row has no button; done once the machine
   * reports the decision (`access.decided`).
   */
  "device.folder_request",
  /**
   * A computer paired before agents could use a person's internet lends its own now (ADR 0237, migration 0351): its
   * owner, else who configures the workspace (one marked the workspace's, or whose owner left), once per computer
   * (`device-internet:<machineId>`), the computer in `source.machineId` with its name in `source.label`. Inbox only,
   * with "Turn off"; done once it is off.
   */
  "device.internet_shared",
  /**
   * "Pedir a um admin" (`POST …/admin-asks`, `admin-asks.ts`): to whoever may do it, the asker as actor, what in
   * `latest.reason` (`channel_agent`, `create_agents`, `webhook` with the service in `latest.title`). `channel_agent`
   * names `source.channelId` (its name in `label`) and `agentId`, waits, and is done once the agent is added.
   */
  "admin_ask",
  /**
   * "Pedir para falar" (`talk-asks.ts`): a person asks to talk to an agent their message named that doesn't answer them.
   * To its owner (else who manages it), waiting, one row per ask (`talk-ask:<askId>`), the person as actor,
   * `source.requestId` the ask, `agentId` and its name in `label`, `channelId`, `threadId` and `messageId` their message.
   * "Responder esta vez", "Deixar sempre" or "Agora não" on the row; done once anyone decides.
   */
  "talk_request",
  /**
   * The right hand found something that stops the team and only this person can fix (`team-watch.ts`): one open row
   * per person and cause, the right hand as actor, `latest.reason` the cause (`sign_in`, `connector`, `mailbox`,
   * `database`, `budget_out`, `budget_low`, `computer`), `latest.names` the first things it is about and `count` how
   * many, `latest.text` the whole sentence with the one way out, in the person's language. `source` names the one
   * agent, computer or plan when it is about one. Waiting, but for `budget_low`, which stops nothing yet. Done once
   * nothing of that cause is wrong.
   */
  "team_watch",
  /**
   * The person's account signed in on another device with a sign-in a signed-in one of theirs made ("Open on another
   * device": the phone's QR code, the link or the typed code): them alone, in the workspace that device had open (else
   * their first), one row per new session. `latest.reason` `link` or `code`, `latest.browser` the browser's family
   * (`chrome 142`, `app` for the phone app), `latest.os` its system and `latest.ip` its address. Inbox only. Also a
   * GitHub account linked on a server that sends no email (`recordGitHubLinked`): `reason` `github`, the login in `title`.
   */
  "new_sign_in",
  /**
   * Something happened to the person's own personal agent that they didn't do (ADR 0283): them alone, the agent in
   * `source.agentId` with its name in `source.label`, `latest.reason` what: `handle_ceded` (the workspace took its
   * handle; the new one in `latest.title`, the one it lost in `latest.detail`), `held` or `released` (an admin paused it
   * or let it go, the admin as actor), `deleted` (an admin deleted it). `latest.text` says it in English. Inbox only.
   */
  "personal_agent",
  /**
   * Someone calls the person (ADR 0298): one row per call (`call:<callId>`), the caller as actor, `source.callId` and
   * `channelId` the conversation. Done once they answer, decline or miss it.
   */
  "call_incoming",
  /** A call rang and nobody answered on any device (ADR 0298): one row per call, opening its conversation. */
  "call_missed",
  /**
   * Too many emails from the workspace's agents came back or were reported as spam, so none leaves for now (ADR 0333):
   * who configures the workspace, one row per pause, `latest.reason` `bounce` or `complaint` and `latest.percent` the
   * share. Done once sending is back.
   */
  "mail_paused",
  /**
   * The workspace's own domain for its agents' email, named in `latest.title` (ADR 0333), to who configures the
   * workspace. `latest.reason` `broken`: its DNS records are gone, so email from its addresses waits. `given_up`: they
   * stayed gone for 30 days and the server let the domain go, its agents back on the server's own addresses. One row
   * for each; done once the domain works again or is removed.
   */
  "mail_domain",
  /**
   * Conversations by email with somebody outside that got no answer because of whom an agent answers (ADR 0333): who
   * decides for it, one line for each agent, the agent as actor, `count` how many now and `source.mailThreadId` the
   * only one. It changes and goes away with them (`tellUnanswered`). `latest.text` says it for an app that doesn't know
   * the kind, and none of it is the sender's. Inbox only.
   */
  "mail_unanswered",

  /**
   * The time a person chose to be reminded of a message came (ADR 0332): them alone, the message's author as actor
   * (none on their own), opening the message. One row per time chosen.
   */
  "message_reminder",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** `done`: "Concluídas", what the person marked done in the last `DONE_KEPT_MS`, the latest first (not counted). */
export const NOTIFICATION_FILTERS = [
  "forYou",
  "following",
  "snoozed",
  "all",
  "mentions",
  "waiting",
  "unread",
  "reactions",
  "updates",
  "done",
] as const;
export type NotificationFilter = (typeof NOTIFICATION_FILTERS)[number];

export interface NotificationActor {
  type: "user" | "agent";
  id: string;
}

export interface NotificationSource {
  /** The channel, separate from label which can be replaced with a thread title. */
  channelName?: string;
  supportConnection?: string;
  supportCase?: string;
  supportVersion?: number;
  channelId?: string;
  threadId?: string;
  messageId?: string;
  dmId?: string;
  issueId?: string;
  issueNumber?: number;
  topicId?: string;
  approvalId?: string;
  questionId?: string;
  missionId?: string;
  routineId?: string;
  /** A computer connected to the organization (ADR 0036). */
  machineId?: string;
  /** An agent's browser handoff (ADR 0040). */
  handoffId?: string;
  /** Which of the agent's screens it is on, when not its browser (ADR 0058). */
  screen?: ScreenKind;
  /** `change_request`: the proposed change to decide (ADR 0137). */
  proposalId?: string;
  /** `change_request` of a right hand's catalog card (`messageId`): the action's id. */
  action?: string;
  /** `agent_unreached`: the routine's creator, whom the agent's owner may let talk to `agentId`. */
  userId?: string;
  /** The agent held on agentes.chat Cloud (`org_standing` to `agent_hold`, its name in `label`); a widget's agent. */
  agentId?: string;
  /** A board (ADR 0135): `widget_alert`, `widget_failed`, `dashboard_proposal`. */
  dashboardId?: string;
  /** A widget (ADR 0135): `widget_alert`, `widget_failed`. */
  widgetId?: string;
  /** A skill of the library (`skill_update`). */
  skillId?: string;
  /** A plan's account (`plan_lent`). */
  accountId?: string;
  /**
   * `device.join_request`: the computer asking to join (`POST …/devices/requests/{id}/approve`);
   * `device.access_request`: the agent's request to use a device (`POST …/devices/access-requests/{id}/decide`).
   */
  requestId?: string;
  /** A phone reached through a connected computer (bring your own devices). */
  phoneId?: string;
  /** `device.in_use`, `device.waiting`, `device.access_request`: the agent's run on the device. */
  runId?: string;
  /** A message in a live file's conversation (ADR 0199): the file, which the apps open with it at `messageId`. */
  artifactId?: string;
  /**
   * A code session's conversation (ADR 0215): the apps open the session on the Code page. Also a device request asked
   * in a code session (`device.access_request`, ADR 0215 §18), which still opens the device: the apps route device
   * kinds first.
   */
  codeSessionId?: string;
  /** A call (ADR 0298): `call_incoming`, `call_missed`. */
  callId?: string;
  /** Channel name, thread title, issue title, topic title, mission or routine name, widget or board title. */
  label?: string;
  /** Root whose title or excerpt supplies the label. The write resolves it under the message lock. */
  labelMessageId?: string;
  /** Revision from which a message producer computed the latest text. Checked before publishing the row. */
  messageEditedAt?: string | null;

  /** `mail_unanswered` of one conversation: which, in the email of `agentId`. */
  mailThreadId?: string;
}

export interface NotificationLatest {
  /** The author explicitly replied to the recipient. */
  directReply?: boolean;
  /** The recipient was explicitly mentioned in this DM. */
  mentioned?: boolean;
  /** A mention in a DM reply that only the mentions-and-requests setting makes into an alert. */
  focusOnly?: boolean;
  /** Snippet of the latest message, comment, question or summary (plain text, ≤ 280 chars); an approval's why. */
  text?: string;
  /** A message with only a GIF or a sticker (ADR 0091), or a voice message (ADR 0100): which one, so the apps say it in the person's language. */
  media?: "gif" | "sticker" | "voice";
  /** A body the server wrote (`previewMeta`): `text` is its English, the apps say it in the reader's language. */
  meta?: PreviewMeta;
  title?: string;
  /** `dm`: an agent's message sent for someone else (`send_dm`'s `agentDm.byUserId`): their name, for "on behalf of". */
  onBehalfOf?: string;
  emojis?: string[];
  quote?: string;
  statusFrom?: string;
  statusTo?: string;
  /** `org_standing`: the billing hold put on (`payment`, `unpaid`, `ended`; ADR 0079), in place of `text`. */
  billingHold?: string;
  steps?: { done: number; total: number; failedAt?: number };
  suggestions?: string[];
  /** `agent_question`: the message its run posted just before asking, as written (markdown, ≤ 1,500 chars). */
  context?: string;
  expiresAt?: string;
  round?: number;
  rounds?: number;
  /**
   * `routine_paused`: why it paused itself; `routine_failed`: its failed run's code (coded reasons the app
   * translates).
   */
  reason?: string;
  /**
   * `widget_failed` with `missing_credential`: why its agent has no AI (`AgentAi.reason`, coded), kept apart from
   * `text`, which the island, the push and the phone show as it is.
   */
  detail?: string;
  /** `approval`: asked while nobody watched, by a routine (its name) or an unattended run (ADR 0053 §8). */
  origin?: ApprovalOrigin;
  /** `org_standing` to `agent_hold`: the hold's kind, `network` or `operator`, never its reason. */
  holdKind?: string;
  /** `org_standing` on agentes.chat Cloud: the apps read `text` as the restriction does, with how to contest it. */
  cloud?: boolean;
  /**
   * `join_request`: who asked, by name (they aren't members, so no actors), the first `MAX_NAMES` in the order they
   * asked: a merged row names whoever its time is from, and `count` says how many asked in all.
   */
  names?: string[];
  /** `join_request` from a member's suggestion (ADR 0090): who suggested, so a row of one says so. */
  suggestedBy?: string;
  /** `join_request` for an outside collaborator (ADR 0191): who they work for, so a row of one says so. */
  outsideOf?: string;
  /** `composio_limit`: the calls a month allows; `computer_down`, `computer_back`: the webhook calls that waited. */
  calls?: number;
  /** `computer_down`, `computer_back`: when the outage began (ISO). */
  since?: string;
  /** Per-recipient choice for outage and recovery banners. */
  deviceAlert?: boolean;
  /** `computer_disk_full`: the share of the disk in use (0 to 1) and the GB left. */
  diskUse?: number;
  diskFreeGb?: number;
  /** `computer_disk_full`: the workspace's own Cloud computer, whose disk Settings › Storage shows. */
  storage?: boolean;
  /** `device.join_request`: the computer's system (`darwin`, `windows`, `linux`), address and rough place. */
  os?: string;
  ip?: string;
  /** `new_sign_in`: the browser's family and major version (`chrome 142`), or `app` for the phone app. */
  browser?: string;
  location?: string;
  /** `app_created`: how many of each kind (`agent`, `routine`, `skill`, `memory`, `channel`), summed as rows merge. */
  created?: Record<string, number>;
  /** `browser_handoff` still unanswered an hour later (`remindNotifications`): its push says the agent still needs them. */
  reminder?: boolean;
  /** `run_failed`: every run it stands for (`joinRunFailure`), one per agent and conversation. */
  failures?: RunFailure[];
  /** `run_failed` on a computer brain: the plan's name its cause may name ("the Claude account was disconnected"). */
  plan?: string;
  /** `plan_model_dropped`: the model the agent's turns run now. */
  nowModel?: string;
  /** `usage_limit`: the share of the person's limit used. */
  percent?: number;
  /** `usage_limit` to who decides: the limit, what "Aumentar" raises it to, where it comes from, this month's requests. */
  limitUsd?: number;
  raiseToUsd?: number;
  limitFrom?: string;
  /** `usage_limit`: this month's requests; `computer_down`, `computer_back`: the runs that waited for the computer. */
  runs?: number;
  /** `usage_limit`: the share of the requests made with the agent in `title`. */
  share?: number;
  /** A reminder of what was left unread (`remindUnread`): how many things still wait on the person, this one included. */
  still?: number;

  /** `routine_waiting_plan`, `plan_near_limit`: when the plan's limit resets (ISO), when the plan said. */
  resetsAt?: string;
  /** `plan_near_limit`: its coding plan's id, else its CLI's, for its mark. */
  provider?: string;
  /** `plan_near_limit`: the limit almost full (`PlanWindowKind`). */
  window?: string;
  /** `routine_waiting_plan`: the routines that wait on it, which `count` counts. */
  routineIds?: string[];
  /** `change_request` of a team's card: how many agents it proposes. */
  agents?: number;
  /** `mail_unanswered`: when the newest email it ever counted came in (UTC, microseconds): one no newer isn't news. */
  upTo?: string;
}

/** A run that failed, as its `run_failed` row lists it: `key` its agent and conversation, the rest its source. */
export interface RunFailure {
  key: string;
  agentId: string;
  channelId: string;
  threadId?: string;
  messageId: string;
  label?: string;
}

export interface NotificationView {
  id: string;
  kind: NotificationKind;
  waiting: boolean;
  actors: NotificationActor[];
  count: number;
  source: NotificationSource;
  latest: NotificationLatest;
  readAt: string | null;
  doneAt: string | null;
  snoozedUntil: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationCounts {
  all: number;
  mentions: number;
  waiting: number;
  unread: number;
  updates: number;
  reactions: number;
}

export interface NotificationDeps {
  db: Database;
  pubsub?: PubSub;
  now?: () => Date;
  /** Queue live effects until the enclosing transaction commits. */
  afterCommit?: (effect: (committed: NotificationDeps) => Promise<void>) => void;
}

type Row = typeof notifications.$inferSelect;
type StoredRow = Row & { refreshed?: true };

/** Kinds whose events merge into one open row of their group. */
const MERGING: ReadonlySet<NotificationKind> = new Set([
  "thread_reply",
  "agent_reply",
  "issue_comment",
  "reaction",
  "join_request",
  // One per approval card: requests joining it update it, read or not (`notifyApproval`).
  "approval",
  "app_created",
  // A widget's alerts while one is unread: the latest words replace the older ones.
  "widget_alert",
  // An agent's changes to a skill gather in one row while unread (`notifySkillUpdate` `edited`); its other notices
  // have a key of their own each.
  "skill_update",
  // An agent's skipped catch-ups of one line gather in one row while unread, counting them.
  "catch_up_closed",
  // The day's decisions the right hand made for the person, one row while unread.
  "right_hand_decided",
  // The day's changes agents applied, one row while unread.
  "proposal_applied",
  // One per person, read or not, until nothing waits on them.
  "proposal_waiting",
  // One per plan sign-in, read or not, counting the routines that wait on it.
  "routine_waiting_plan",
  // One for each agent, read or not, as long as emails wait (`tellUnanswered`).
  "mail_unanswered",
]);
/**
 * Group key prefix of what the right hand wrote in a DM by itself (`notifyMessage`): reading the conversation
 * resolves these rows (`markChannelRead`), as it does an agent's replies there.
 */
export const unaskedGroup = (channelId: string) => `unasked:${channelId}:`;
/** "Menções" in the inbox: what was said to me. */
const MENTION_KINDS: NotificationKind[] = ["mention", "dm", "agent_reply", "agent_question"];
/** A read reaction row still takes new reactions for this long (the "9 min" span on the card). */
export const REACTION_MERGE_MS = 30 * 60_000;
export const MAX_ACTORS = 10;
export const SNIPPET_LENGTH = 280;
export const MAX_PAGE = 100;
/** How far ahead a notification can be snoozed. */
export const MAX_SNOOZE_MS = 365 * 24 * 3600_000;
/** How far back "Concluídas" lists. */
export const DONE_KEPT_MS = 30 * 24 * 3600_000;

const nowOf = (deps: { now?: () => Date }) => deps.now?.() ?? new Date();

/** How many people a merged row names (`latest.names`); the rest are counted. */
const MAX_NAMES = 2;

/** Plain text for a card (`snippetOf`), at most `max` chars. `@mentions` stay. */
export function notificationSnippet(text: string | null | undefined, max = SNIPPET_LENGTH): string {
  return snippetOf(text, max);
}

export function notificationView(r: Row): NotificationView {
  return {
    id: r.id,
    kind: r.kind as NotificationKind,
    waiting: r.waiting,
    actors: r.actors,
    count: r.count,
    source: r.source as NotificationSource,
    latest: r.latest as NotificationLatest,
    readAt: r.readAt?.toISOString() ?? null,
    doneAt: r.doneAt?.toISOString() ?? null,
    snoozedUntil: r.snoozedUntil?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

const sameActor = (a: NotificationActor, b: NotificationActor) => a.type === b.type && a.id === b.id;

/** The newest actor first, no duplicates, at most `MAX_ACTORS`. */
export function mergeActors(newest: NotificationActor | null | undefined, before: NotificationActor[]) {
  const list = newest ? [newest, ...before.filter((a) => !sameActor(a, newest))] : before;
  return list.slice(0, MAX_ACTORS);
}

/** A merge's `latest`: the newest event's, the names the row had kept first (each once, `MAX_NAMES`). */
function mergeLatest(next: Record<string, unknown>, before: Record<string, unknown>): Record<string, unknown> {
  if (Array.isArray(next.routineIds) && Array.isArray(before.routineIds))
    return { ...next, routineIds: [...new Set([...before.routineIds, ...next.routineIds])] };
  if (next.created && before.created) {
    const sum = { ...(before.created as Record<string, number>) };
    for (const [kind, n] of Object.entries(next.created as Record<string, number>)) sum[kind] = (sum[kind] ?? 0) + n;
    return { ...next, created: sum };
  }
  if (!Array.isArray(next.names) || !Array.isArray(before.names)) return next;
  return { ...next, names: [...new Set([...before.names, ...next.names])].slice(0, MAX_NAMES) };
}

/** Drops empty values so the stored JSON holds only what is set. */
function compact<T extends object>(value: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v) && v.length === 0) continue;
    out[k] = v;
  }
  return out as T;
}

// ── Writing ───────────────────────────────────────────────────────────────────

export interface NotifyInput {
  orgId: string;
  /** Recipients (people). Empty values, the actor and non-members are dropped. */
  userIds: Iterable<string | null | undefined>;
  kind: NotificationKind;
  groupKey: string;
  waiting?: boolean;
  /** Who did it (newest actor); a person is never notified of their own action. */
  actor?: NotificationActor | null;
  source: NotificationSource;
  latest?: NotificationLatest;
  /** Never to their devices: these recipients were pushed this already (a cap the caller keeps). */
  noPush?: Iterable<string>;
  /** Keep the outage key for recovery without publishing a disabled down event. */
  recoveryMarker?: boolean;
  /** In the inbox and its counts only: no banner, sound or push. */
  quiet?: boolean;
}

/**
 * Creates or merges a notification for each recipient and tells them. Best
 * effort for callers: wrap in `.catch` where a failure must not undo the
 * action that caused it.
 */
export async function notify(deps: NotificationDeps, input: NotifyInput): Promise<NotificationView[]> {
  const actorUser = input.actor?.type === "user" ? input.actor.id : null;
  const wanted = [...new Set([...input.userIds].filter((u): u is string => !!u && u !== actorUser))];
  if (wanted.length === 0) return [];
  // People of this organization only (an agent's id never matches a member).
  const members = await deps.db
    .select({ userId: organizationMembers.userId, prefs: organizationMembers.noticePrefs })
    .from(organizationMembers)
    .where(
      and(eq(organizationMembers.orgId, input.orgId), inArray(organizationMembers.userId, wanted), unsuspendedMember),
    );
  // Several people at once are written in one transaction.
  if (members.length > 1 && !deps.afterCommit && !input.recoveryMarker && !ONE_BY_ONE.has(input.kind)) {
    const told = members
      .map((m) => ({ userId: m.userId, prefs: noticePrefsOf(m.prefs) }))
      .filter((m) => !input.latest?.focusOnly || m.prefs.mentionsAndRequestsOnly);
    const rows = await storeTogether(
      deps,
      input,
      told.map((m) => m.userId),
    );
    if (rows) return tellAll(deps, input, told, rows);
  }
  const out: NotificationView[] = [];
  for (const member of members) {
    const view = await notifyMember(deps, input, member);
    if (view) out.push(view);
  }
  return out;
}

/** The people among `userIds` who are in a live call of the workspace, with that call's channel. */
async function liveCallChannels(db: Executor, orgId: string, userIds: string[]): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const { calls, callParticipants } = schema;
  const rows = await db
    .select({ userId: callParticipants.userId, channelId: calls.channelId })
    .from(calls)
    .innerJoin(callParticipants, eq(callParticipants.callId, calls.id))
    .where(
      and(
        eq(calls.orgId, orgId),
        eq(calls.state, "live"),
        eq(callParticipants.state, "in"),
        inArray(callParticipants.userId, userIds),
      ),
    );
  return new Map(rows.flatMap((r) => (r.userId ? [[r.userId, r.channelId] as const] : [])));
}

/**
 * Who among `rows` is in a live call this isn't about: no banner, no push, it waits in Activity. What waits on them (an
 * approval, a question) still reaches them, or an agent sits blocked until the call ends.
 */
async function callsHolding(
  db: Executor,
  input: Omit<NotifyInput, "userIds">,
  rows: { userId: string; row: Row }[],
): Promise<Set<string>> {
  // The missed call must replace the original ring even during another call.
  const asked = rows.filter((r) => !r.row.waiting && r.row.kind !== "call_missed").map((r) => r.userId);
  const inCall = await liveCallChannels(db, input.orgId, asked).catch(() => new Map<string, string>());
  return new Set([...inCall].flatMap(([userId, channelId]) => (channelId !== input.source.channelId ? [userId] : [])));
}

/** Kinds written under a lock of each person's own (`upsertOne`). */
const ONE_BY_ONE: ReadonlySet<NotificationKind> = new Set([
  "computer_down",
  "computer_back",
  "routine_waiting_plan",
  "mail_unanswered",
  "plan_near_limit",
  "call_missed",
]);

/** Another event of the same group was written at the same moment. */
class GroupRace extends Error {}
/** The first event of a group may collide with others once each; the next time the rows are there, and are waited for. */
const RACE_TRIES = 5;

/**
 * `storeForAll`, again when an event of the same group landed at the same moment: the rows are there by then, and it
 * waits for them and merges. Null when it can't be written together: each person is then written on their own.
 */
async function storeTogether(deps: NotificationDeps, input: Omit<NotifyInput, "userIds">, userIds: string[]) {
  for (let tries = 0; tries < RACE_TRIES; tries++) {
    try {
      return await storeForAll(deps, input, userIds);
    } catch (error) {
      if (!(error instanceof GroupRace)) return null;
    }
  }
  return null;
}

/**
 * `storeNotification` for several people, in one transaction and as many statements for twenty as for two: each one's
 * row, written or merged. Nobody's is left out silently but a one-off's already told; a race throws, and the whole is
 * undone.
 */
async function storeForAll(deps: NotificationDeps, input: Omit<NotifyInput, "userIds">, userIds: string[]) {
  // One order for everyone: two events of a group at once never wait for each other in a circle.
  const people = [...userIds].sort();
  if (people.length === 0) return [];
  return deps.db.transaction(async (tx) => {
    const settled = await settledInput(tx, input, people);
    if (!settled) return [];
    const now = nowOf(deps);
    const source = compact(settled.source) as Record<string, unknown>;
    const latest = compact(settled.latest ?? {}) as Record<string, unknown>;
    const ofGroup = and(
      eq(notifications.orgId, input.orgId),
      eq(notifications.groupKey, input.groupKey),
      inArray(notifications.userId, people),
    );
    const merging = MERGING.has(input.kind);
    const found: Row[] = merging
      ? await tx
          .select()
          .from(notifications)
          .where(and(ofGroup, openRow(input.kind, now)))
          .orderBy(notifications.userId, sql`${notifications.readAt} is not null`, desc(notifications.updatedAt))
          .for("update")
      : [];
    const seen = merging ? found : await tx.select({ userId: notifications.userId }).from(notifications).where(ofGroup);
    const had = new Set(seen.map((r) => r.userId));
    const fresh = people.filter((userId) => !had.has(userId));
    const added =
      fresh.length > 0
        ? await tx
            .insert(notifications)
            .values(fresh.map((userId) => freshRow(input, userId, source, latest, now)))
            .onConflictDoNothing()
            .returning()
        : [];
    if (added.length !== fresh.length) throw new GroupRace();
    // Each person's first: unread before read, then the latest.
    const open = [...new Map([...found].reverse().map((r) => [r.userId, r])).values()];
    if (open.length === 0) return added;
    const merges = open.map((r) => {
      const m = mergedInto(r, input, source, latest);
      return { id: r.id, actors: m.actors, latest: m.latest, source: m.source, prior: m.priorMessageIds };
    });
    const merged = await tx
      .update(notifications)
      .set({
        actors: sql`v.actors`,
        count: sql`${notifications.count} + 1`,
        latest: sql`v.latest`,
        source: sql`v.source`,
        priorMessageIds: sql`array(select jsonb_array_elements_text(v.prior)::uuid)`,
        readAt: null,
        updatedAt: now,
      })
      .from(
        sql`jsonb_to_recordset(${JSON.stringify(merges)}::text::jsonb)
          as v(id uuid, actors jsonb, latest jsonb, source jsonb, prior jsonb)`,
      )
      .where(sql`${notifications.id} = v.id`)
      .returning(getTableColumns(notifications));
    if (merged.length !== open.length) throw new GroupRace();
    return [...added, ...(merged as Row[])];
  });
}

/** What `notifyMember` tells each person once their row is stored, what it reads for that read once for all of them. */
async function tellAll(
  deps: NotificationDeps,
  input: NotifyInput,
  members: { userId: string; prefs: ReturnType<typeof noticePrefsOf> }[],
  rows: Row[],
): Promise<NotificationView[]> {
  const { db } = deps;
  const now = nowOf(deps);
  const byUser = new Map(rows.map((r) => [r.userId, r]));
  const told = members.flatMap((m) => {
    const row = byUser.get(m.userId);
    return row ? [{ ...m, row, view: notificationView(row) }] : [];
  });
  const noPush = new Set(input.noPush ?? []);
  const ids = told.map((t) => t.userId);
  const inCall = await callsHolding(db, input, told);
  const toPush = told.filter(
    (t) =>
      !input.quiet &&
      t.row.count === 1 &&
      !noPush.has(t.userId) &&
      (!inCall.has(t.userId) || planResetAhead(t.row, now)) &&
      pushWorthy(t.row, now, t.prefs),
  );
  const [activities, counts, devices] = await Promise.all([
    withLiveActivity(db, ids).catch(() => new Set<string>()),
    deps.pubsub ? badgeCountsOf(db, input.orgId, ids, now).catch(() => null) : null,
    // Not known: each is asked on its own, as `enqueuePush` does.
    mayHavePushDevice(
      db,
      toPush.map((t) => t.userId),
      input.orgId,
    ).catch(() => new Set(ids)),
  ]);
  for (const { userId, prefs, row, view } of told) {
    if (!(row.snoozedUntil && row.snoozedUntil.getTime() > now.getTime()))
      await publishUserEvent(deps.pubsub, input.orgId, userId, {
        type: "notification.upserted",
        notification: view,
        alert: !input.quiet && !inCall.has(userId) && !planResetAhead(row, now) && notificationAlertsOn(prefs, row),
      });
    if (activities.has(userId)) await queueLiveActivity(db, userId).catch(() => {});
    const c = counts?.get(userId);
    if (c) await publishUserEvent(deps.pubsub, input.orgId, userId, { type: "notification.counts", ...c });
  }
  for (const { userId, prefs, row } of toPush)
    if (devices.has(userId)) await enqueuePush(db, row, now, prefs).catch(() => false);
  return told.map((t) => t.view);
}

/** Write to a recipient whose membership and preferences the producer already read in its transaction. */
export async function notifyMember(
  deps: NotificationDeps,
  input: Omit<NotifyInput, "userIds">,
  member: { userId: string; prefs: (typeof organizationMembers.$inferSelect)["noticePrefs"] },
): Promise<NotificationView | null> {
  const { userId } = member;
  const prefs = noticePrefsOf(member.prefs);
  if (input.latest?.focusOnly && !prefs.mentionsAndRequestsOnly) return null;
  const row = await storeNotification(deps, input, userId);
  if (!row || input.recoveryMarker) return null;
  if (row.refreshed) {
    if (!(row.snoozedUntil && row.snoozedUntil.getTime() > nowOf(deps).getTime()))
      await afterNotificationCommit(deps, (committed) => publishRefreshed(committed, row));
    return notificationView(row);
  }
  const view = notificationView(row);
  const resetAhead = planResetAhead(row, nowOf(deps));
  const callQuiet = (await callsHolding(deps.db, input, [{ userId, row }])).size > 0;
  // Whether it reaches their devices as a notification (ADR 0071 §8): the desktop app's banner reads `alert`.
  await afterNotificationCommit(deps, async (committed) => {
    // A recovery may already have resolved this row after its transaction committed.
    if (deps.afterCommit) {
      const [open] = await committed.db
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(eq(notifications.id, row.id), supportNoticeVisible(), isNull(notifications.doneAt)));
      if (!open) return;
    }
    const snoozed = row.snoozedUntil && row.snoozedUntil.getTime() > nowOf(deps).getTime();
    if (!snoozed)
      await publishUserEvent(committed.pubsub, input.orgId, userId, {
        type: "notification.upserted",
        notification: view,
        alert: !input.quiet && !callQuiet && !resetAhead && notificationAlertsOn(prefs, row),
      });
    await publishCounts(committed, input.orgId, userId);
  });
  // Their phone and browsers too (ADR 0035, 0071), through the outbox. A group pushes once while unread.
  // Never to their devices when the caller already pushed it to them (`noPush`).
  const pushed = input.noPush ? new Set(input.noPush).has(userId) : false;
  if (row.count === 1 && !pushed && !input.quiet && (!callQuiet || resetAhead))
    await enqueuePush(deps.db, row, nowOf(deps), prefs).catch(() => false);
  return view;
}

async function afterNotificationCommit(deps: NotificationDeps, effect: (committed: NotificationDeps) => Promise<void>) {
  if (deps.afterCommit) deps.afterCommit(effect);
  else await effect(deps);
}

async function storeNotification(
  deps: NotificationDeps,
  input: Omit<NotifyInput, "userIds">,
  userId: string,
): Promise<StoredRow | null> {
  if (!quotedIds(input.source).length) return upsertOne(deps, input, userId);
  return deps.db.transaction(async (tx) => {
    const settled = await settledInput(tx, input, [userId]);
    return settled ? upsertOne({ ...deps, db: tx }, settled, userId) : null;
  });
}

/** The messages a notification quotes: what it is about, and the thread it is named by. */
const quotedIds = ({ messageId, labelMessageId }: NotificationSource) => [
  ...new Set([messageId, labelMessageId].filter((id): id is string => !!id && UUID.test(id))),
];

/**
 * The notification with its words as its messages have them now, those messages locked until the caller's transaction
 * ends; null once the one it is about was deleted or edited since.
 */
async function settledInput<T extends Omit<NotifyInput, "userIds">>(
  tx: Executor,
  input: T,
  recipients: string[],
): Promise<T | null> {
  const { messageId, labelMessageId, messageEditedAt } = input.source;
  const ids = quotedIds(input.source);
  if (!ids.length) return input;
  const { messages, threads } = schema;
  const locked = await tx
    .select()
    .from(messages)
    .where(and(eq(messages.orgId, input.orgId), inArray(messages.id, ids)))
    .orderBy(messages.id)
    .for("share");
  const message = locked.find((row) => row.id === messageId);
  if (messageId && UUID.test(messageId) && (!message || wordsGone(message))) return null;
  const edited =
    !!message && messageEditedAt !== undefined && (message.editedAt?.toISOString() ?? null) !== messageEditedAt;
  // Only repeat an explicit mention when these recipients are still named in the locked message.
  if (edited && (input.kind !== "mention" || !recipients.every((id) => message.mentionedUserIds.includes(id))))
    return null;
  const root = locked.find((row) => row.id === labelMessageId);
  let label = input.source.label;
  if (root && !root.deletedAt && !isConfidential(root.meta)) {
    const [thread] = await tx
      .select({ title: threads.title, titleAuto: threads.titleAuto })
      .from(threads)
      .where(and(eq(threads.orgId, input.orgId), eq(threads.rootMessageId, root.id)));
    const title = root.meta.quotesRedacted && thread?.titleAuto ? null : thread?.title;
    label = title || notificationSnippet(readableBody(root.body, root.meta), 80) || label;
  }
  // Some producers attach a message for navigation without a revision. If its quoted text changed, derive the
  // snippet from the locked row instead of allowing a delayed producer to bring back the older copy.
  const latest =
    message && (edited || (messageEditedAt === undefined && message.meta.quotesRedacted === true)) && input.latest
      ? {
          ...input.latest,
          meta: undefined,
          ...(input.latest.text !== undefined
            ? {
                text: isConfidential(message.meta) ? "" : notificationSnippet(readableBody(message.body, message.meta)),
              }
            : {}),
          ...(input.latest.quote !== undefined
            ? {
                quote: isConfidential(message.meta)
                  ? ""
                  : notificationSnippet(readableBody(message.body, message.meta), 140),
              }
            : {}),
        }
      : input.latest;
  return {
    ...input,
    latest,
    source: { ...input.source, label, ...(edited ? { messageEditedAt: message.editedAt?.toISOString() ?? null } : {}) },
  };
}

/** A person's new row. */
const freshRow = (
  input: Omit<NotifyInput, "userIds">,
  userId: string,
  source: Record<string, unknown>,
  latest: Record<string, unknown>,
  now: Date,
) => ({
  orgId: input.orgId,
  userId,
  kind: input.kind,
  doneAt: input.recoveryMarker ? now : null,
  waiting: input.waiting ?? false,
  groupKey: input.groupKey,
  actors: mergeActors(input.actor, []),
  count: 1,
  source,
  latest,
  createdAt: now,
  updatedAt: now,
});

/** Which rows of a group its next event merges into. */
const openRow = (kind: NotificationKind, now: Date) =>
  and(
    isNull(notifications.doneAt),
    kind === "approval" || kind === "proposal_waiting" || kind === "routine_waiting_plan" || kind === "mail_unanswered"
      ? undefined
      : kind === "reaction"
        ? or(isNull(notifications.readAt), gt(notifications.updatedAt, new Date(now.getTime() - REACTION_MERGE_MS)))
        : isNull(notifications.readAt),
  );

/** What an event leaves of the open row it merges into, but its count and times. */
const mergedInto = (
  open: Row,
  input: Omit<NotifyInput, "userIds">,
  source: Record<string, unknown>,
  latest: Record<string, unknown>,
) => ({
  actors: mergeActors(input.actor, open.actors),
  latest: Object.keys(latest).length ? mergeLatest(latest, open.latest) : open.latest,
  // A key the event says is none now clears what the row kept.
  source: compact({ ...open.source, ...input.source, ...source }) as Record<string, unknown>,
  priorMessageIds:
    typeof open.source.messageId === "string" &&
    UUID.test(open.source.messageId) &&
    typeof source.messageId === "string" &&
    source.messageId !== open.source.messageId &&
    source.channelId === open.source.channelId
      ? [...open.priorMessageIds, open.source.messageId]
      : open.priorMessageIds,
});

async function upsertOne(
  deps: NotificationDeps,
  input: Omit<NotifyInput, "userIds">,
  userId: string,
): Promise<StoredRow | null> {
  const { db } = deps;
  const now = nowOf(deps);
  const { messageId, channelId } = input.source;
  if (
    input.waiting &&
    messageId &&
    channelId &&
    ["agent_question", "secret_request", "approval"].includes(input.kind)
  ) {
    // The post-commit notifier may still hold the old address of a work card. A move either
    // retargets the saved notice or finishes before this read. Never publish a second notice.
    return db.transaction(async (tx) => {
      const { messages } = schema;
      const [card] = await tx
        .select({ threadId: messages.threadId })
        .from(messages)
        .where(and(eq(messages.orgId, input.orgId), eq(messages.channelId, channelId), eq(messages.id, messageId)))
        .for("share");
      const source = card ? { ...input.source, threadId: card.threadId ?? undefined } : input.source;
      return writeNotice(deps, tx, { ...input, source }, userId, now);
    });
  }
  return writeNotice(deps, db, input, userId, now);
}

async function writeNotice(
  deps: NotificationDeps,
  db: Database,
  input: Omit<NotifyInput, "userIds">,
  userId: string,
  now: Date,
): Promise<StoredRow | null> {
  const source = compact(input.source) as Record<string, unknown>;
  const latest = compact(input.latest ?? {}) as Record<string, unknown>;
  const fresh = (into = db) =>
    into
      .insert(notifications)
      .values(freshRow(input, userId, source, latest, now))
      .onConflictDoNothing()
      .returning();
  const sameGroup = and(
    eq(notifications.orgId, input.orgId),
    eq(notifications.groupKey, input.groupKey),
    eq(notifications.userId, userId),
  );

  if (!MERGING.has(input.kind)) {
    // One row per event: the same key again (a retried job) changes nothing.
    const once = async (into: Database) => {
      const [seen] = await into
        .select({ id: notifications.id, doneAt: notifications.doneAt, doneByUser: notifications.doneByUser })
        .from(notifications)
        .where(sameGroup)
        .limit(1);
      if (seen?.doneAt && !seen.doneByUser && input.kind === "plan_near_limit") {
        // A limit that had room again and filled once more: the row comes back as its person left it, read or not.
        const [back] = await into
          .update(notifications)
          .set({ source, latest, doneAt: null, updatedAt: now })
          .where(eq(notifications.id, seen.id))
          .returning();
        return back ?? null;
      }
      if (seen && input.kind === "call_missed") {
        // Except a call missed again, which says so once per ring missed: its one line is news again.
        const [again] = await into
          .update(notifications)
          .set({
            actors: mergeActors(input.actor, []),
            source,
            readAt: null,
            doneAt: null,
            doneByUser: false,
            snoozedUntil: null,
            updatedAt: now,
          })
          .where(eq(notifications.id, seen.id))
          .returning();
        return again ?? null;
      }
      if (seen) return null;
      const [row] = await fresh(into);
      return row ?? null;
    };
    if (deps.afterCommit || (input.kind !== "computer_down" && input.kind !== "computer_back")) return once(db);
    // The close job and heartbeat sweep may race, even after the first row was read.
    return db.transaction(async (tx) => {
      const key = `${input.orgId}:${userId}:${input.groupKey}`;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
      return once(tx);
    });
  }

  for (let attempt = 0; attempt < 4; attempt++) {
    const [open] = await db
      .select()
      .from(notifications)
      .where(and(sameGroup, openRow(input.kind, now)))
      .orderBy(sql`${notifications.readAt} is not null`, desc(notifications.updatedAt))
      .limit(1);
    if (open) {
      const merged = mergedInto(open, input, source, latest);
      const { routineIds, resetsAt } = merged.latest as NotificationLatest;
      const before = open.latest as NotificationLatest;
      const counted = routineIds !== undefined && routineIds.length === before.routineIds?.length;
      try {
        const [row] = await db
          .update(notifications)
          .set({
            ...merged,
            count: routineIds ? routineIds.length : sql`${notifications.count} + 1`,
            ...(counted ? {} : { readAt: null, updatedAt: now }),
          })
          .where(
            and(
              eq(notifications.id, open.id),
              eq(notifications.updatedAt, open.updatedAt),
              eq(notifications.count, open.count),
              isNull(notifications.doneAt),
              open.readAt ? undefined : isNull(notifications.readAt),
            ),
          )
          .returning();
        if (row) return !counted ? row : resetsAt === before.resetsAt ? null : { ...row, refreshed: true };
      } catch {
        // A concurrent unread row of the same group appeared: read again.
      }
      continue;
    }
    const [row] = await fresh();
    if (row) return row;
  }
  return null;
}

/**
 * Auto-resolve: the open notifications of a group (or of every group with
 * this prefix) are done, for everyone or for some people. Emits `removed`.
 */
export async function resolveNotifications(
  deps: NotificationDeps,
  orgId: string,
  match: {
    groupKey?: string;
    groupKeyPrefix?: string;
    handledBy?: string;
    ids?: string[];
    userIds?: string[];
    kind?: NotificationKind;
    /**
     * Rows about this conversation (`source.channelId`, and `source.threadId` when given; `threadId: null`: outside
     * its threads), whatever their group.
     */
    place?: { channelId: string; threadId?: string | null };
  },
): Promise<number> {
  if (!match.groupKey && !match.groupKeyPrefix && !match.ids?.length && !match.place) return 0;
  if (match.userIds && match.userIds.length === 0) return 0;
  const threadId = sql`${notifications.source}->>'threadId'`;
  const rows = await deps.db
    .update(notifications)
    .set({
      doneAt: nowOf(deps),
      readAt: match.handledBy
        ? sql`case when ${notifications.userId} = ${match.handledBy} then coalesce(${notifications.readAt}, now()) else ${notifications.readAt} end`
        : undefined,
    })
    .where(
      and(
        eq(notifications.orgId, orgId),
        isNull(notifications.doneAt),
        match.groupKey ? eq(notifications.groupKey, match.groupKey) : undefined,
        match.groupKeyPrefix ? like(notifications.groupKey, `${escapeLike(match.groupKeyPrefix)}%`) : undefined,
        match.ids ? inArray(notifications.id, match.ids) : undefined,
        match.userIds ? inArray(notifications.userId, match.userIds) : undefined,
        match.kind ? eq(notifications.kind, match.kind) : undefined,
        match.place ? sql`${notifications.source}->>'channelId' = ${match.place.channelId}` : undefined,
        match.place?.threadId ? sql`${threadId} = ${match.place.threadId}` : undefined,
        match.place?.threadId === null ? sql`${threadId} is null` : undefined,
      ),
    )
    .returning({ id: notifications.id, userId: notifications.userId, source: notifications.source });
  const refreshed =
    match.handledBy &&
    (await setInboxReads(
      deps.db,
      orgId,
      match.handledBy,
      rows.filter((r) => r.userId === match.handledBy),
    ));
  await afterNotificationCommit(deps, async (committed) => {
    const users = new Set<string>();
    for (const r of rows) {
      users.add(r.userId);
      await publishUserEvent(committed.pubsub, orgId, r.userId, { type: "notification.removed", id: r.id });
    }
    for (const userId of users)
      await publishCounts(committed, orgId, userId, Boolean(refreshed && userId === match.handledBy));
  });
  return rows.length;
}

/** What people (or an agent on its own) said to me in a conversation, read there like in the inbox. */
const SAID_HERE: NotificationKind[] = ["dm", "mention", "reaction"];

/**
 * Reading a conversation reads what was said to me there: a channel or DM (`threadId` unset) its DMs, mentions and
 * reactions outside threads, a thread its replies and those inside it. Read, not done: they stay in the inbox, out of
 * the unread count, as "Marcar como lido" leaves them. Only what landed by `at`, so a message arriving after the read
 * stays unread. Their group keys hold a message or thread id, so the match is on `source`, not a key prefix.
 */
export async function readConversationNotifications(
  deps: NotificationDeps,
  orgId: string,
  userId: string,
  place: { channelId: string; threadId?: string },
  at: Date,
): Promise<number> {
  const threadId = sql`${notifications.source}->>'threadId'`;
  const rows = await deps.db
    .update(notifications)
    .set({ readAt: at })
    .where(
      and(
        eq(notifications.orgId, orgId),
        eq(notifications.userId, userId),
        isNull(notifications.doneAt),
        isNull(notifications.readAt),
        lte(notifications.updatedAt, at),
        sql`${notifications.source}->>'channelId' = ${place.channelId}`,
        // A task's mention carries the task's home channel, not the conversation it was said in.
        sql`${notifications.source}->>'issueId' is null`,
        place.threadId
          ? or(
              and(inArray(notifications.kind, SAID_HERE), sql`${threadId} = ${place.threadId}`),
              and(
                eq(notifications.kind, "thread_reply"),
                or(sql`${threadId} = ${place.threadId}`, eq(notifications.groupKey, `thread:${place.threadId}`)),
              ),
            )
          : and(inArray(notifications.kind, SAID_HERE), sql`${threadId} is null`),
      ),
    )
    .returning();
  for (const r of rows) {
    await publishUserEvent(deps.pubsub, orgId, userId, {
      type: "notification.upserted",
      notification: notificationView(r),
      alert: false,
    });
  }
  if (rows.length) await publishCounts(deps, orgId, userId);
  return rows.length;
}

// ── Failures of one cause ─────────────────────────────────────────────────────

/**
 * Runs failing for one cause this close together (a signed-out account, a computer refusing turns) share one
 * `run_failed` row while it is open: "15 agents couldn't go on: the Claude account was disconnected".
 */
export const RUN_FAILED_GROUP_MS = 15 * 60_000;
/** How many runs a row lists (`count` goes on counting). */
const MAX_FAILURES = 100;

/** The runs a `run_failed` row stands for (a row from before `failures` stands for its own source). */
function failuresOf(r: Row): RunFailure[] {
  const l = r.latest as NotificationLatest;
  if (l.failures) return l.failures;
  const s = r.source as NotificationSource;
  return s.agentId && s.channelId && s.messageId
    ? [
        compact({
          key: r.groupKey,
          agentId: s.agentId,
          channelId: s.channelId,
          threadId: s.threadId,
          messageId: s.messageId,
          label: s.label,
        }),
      ]
    : [];
}

const hasFailure = (key: string) => sql`${notifications.latest}->'failures' @> ${JSON.stringify([{ key }])}::jsonb`;

/** A row says something else, with nothing new in it: no banner, no sound. */
async function publishRefreshed(deps: NotificationDeps, row: Row) {
  await publishUserEvent(deps.pubsub, row.orgId, row.userId, {
    type: "notification.upserted",
    notification: notificationView(row),
    alert: false,
  });
}

async function publishRow(deps: NotificationDeps, row: Row, fresh = false, pushKey?: string) {
  const now = nowOf(deps);
  const prefs = fresh ? await readNoticePrefs(deps.db, row.orgId, row.userId) : undefined;
  const alert =
    prefs !== undefined && !(row.snoozedUntil && row.snoozedUntil > now) && notificationAlertsOn(prefs, row);
  const sendAgain = alert && prefs?.mentionsAndRequestsOnly && pushKey;
  await publishUserEvent(deps.pubsub, row.orgId, row.userId, {
    type: "notification.upserted",
    notification: notificationView(row),
    alert,
    ...(sendAgain ? { fresh: true } : {}),
  });
  await publishCounts(deps, row.orgId, row.userId);
  if (sendAgain)
    await enqueuePush(deps.db, row, now, prefs, `push.send:${row.id}:activity:${sendAgain}`).catch(() => false);
}

/**
 * A run failed for `cause` (`latest.reason`, `latest.plan`): when the person has an open `run_failed` row already
 * listing it, nothing; when one of that cause moved within `RUN_FAILED_GROUP_MS`, it joins that row (unread again,
 * no push). False when it needs a row of its own. Call it under a lock on the person's failures, with the insert.
 */
export async function joinRunFailure(
  deps: NotificationDeps,
  orgId: string,
  userId: string,
  failure: RunFailure,
  cause: { reason: string; plan?: string },
): Promise<boolean> {
  const { db } = deps;
  const now = nowOf(deps);
  const mine = and(
    eq(notifications.orgId, orgId),
    eq(notifications.userId, userId),
    eq(notifications.kind, "run_failed"),
    isNull(notifications.doneAt),
  );
  const [listed] = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(mine, hasFailure(failure.key)))
    .limit(1);
  if (listed) return true;
  const [open] = await db
    .select()
    .from(notifications)
    .where(
      and(
        mine,
        sql`${notifications.latest}->>'reason' = ${cause.reason}`,
        sql`${notifications.latest}->>'plan' is not distinct from ${cause.plan ?? null}`,
        gt(notifications.updatedAt, new Date(now.getTime() - RUN_FAILED_GROUP_MS)),
      ),
    )
    .orderBy(desc(notifications.updatedAt))
    .limit(1);
  if (!open) return false;
  const before = failuresOf(open);
  if (before.some((f) => f.key === failure.key)) return true;
  const [row] = await db
    .update(notifications)
    .set({
      actors: mergeActors({ type: "agent", id: failure.agentId }, open.actors),
      count: sql`${notifications.count} + 1`,
      latest: { ...open.latest, failures: [...before, failure].slice(0, MAX_FAILURES) },
      readAt: null,
      updatedAt: now,
    })
    .where(eq(notifications.id, open.id))
    .returning();
  if (row) await publishRow(deps, row, true);
  return true;
}

/**
 * The agent's run in that conversation (`key`) ended well: it leaves every open `run_failed` row listing it, and a
 * row left with none is done. A row left with one reads as that one's again.
 */
export async function dropRunFailure(deps: NotificationDeps, orgId: string, key: string): Promise<void> {
  const open = and(eq(notifications.orgId, orgId), eq(notifications.kind, "run_failed"), isNull(notifications.doneAt));
  // A shared row keeps its creator's groupKey after the creator leaves it, so groupKey only names rows from before
  // `failures`.
  const candidates = await deps.db
    .select({ id: notifications.id, userId: notifications.userId })
    .from(notifications)
    .where(
      and(
        open,
        or(hasFailure(key), and(eq(notifications.groupKey, key), sql`${notifications.latest}->'failures' is null`)),
      ),
    );
  for (const c of candidates) {
    // Same lock as `notifyRunFailed`, so a join and a drop on one row never overwrite each other.
    await deps.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`run-failed:${orgId}:${c.userId}`}))`);
      const d = { ...deps, db: tx };
      const [r] = await tx
        .select()
        .from(notifications)
        .where(and(open, eq(notifications.id, c.id)));
      if (!r) return;
      const before = failuresOf(r);
      const rest = before.filter((f) => f.key !== key);
      if (rest.length === before.length) return;
      const first = rest[0];
      if (!first) {
        await resolveNotifications(d, orgId, { ids: [r.id] });
        return;
      }
      const { key: _, ...source } = first;
      const [row] = await tx
        .update(notifications)
        .set({
          actors: rest.reduce<NotificationActor[]>(
            (list, f) => mergeActors({ type: "agent", id: f.agentId }, list),
            [],
          ),
          count: Math.max(rest.length, r.count - 1),
          source,
          latest: { ...r.latest, failures: rest },
        })
        .where(eq(notifications.id, r.id))
        .returning();
      if (row) await publishRow(d, row);
    });
  }
}

/**
 * Access lost: a person's notifications from a channel they left go for good, snippets included. Approvals stay:
 * who is told is `notifiedIds` and who keeps one is who may decide it (`stillDecides`), not the channel.
 */
export async function clearChannelNotifications(
  deps: NotificationDeps,
  orgId: string,
  userId: string,
  channelId: string,
): Promise<number> {
  const rows = await deps.db
    .delete(notifications)
    .where(
      and(
        eq(notifications.orgId, orgId),
        eq(notifications.userId, userId),
        sql`${notifications.source}->>'channelId' = ${channelId}`,
        ne(notifications.kind, "approval"),
      ),
    )
    .returning({ id: notifications.id });
  for (const r of rows) await publishUserEvent(deps.pubsub, orgId, userId, { type: "notification.removed", id: r.id });
  if (rows.length) await publishCounts(deps, orgId, userId);
  return rows.length;
}

/** A task is gone: everyone's notifications about it go too, live. */
export async function clearIssueNotifications(deps: NotificationDeps, orgId: string, issueIds: readonly string[]) {
  if (issueIds.length === 0) return;
  const rows = await deps.db
    .delete(notifications)
    .where(and(eq(notifications.orgId, orgId), inArray(sql`${notifications.source}->>'issueId'`, issueIds)))
    .returning({ id: notifications.id, userId: notifications.userId });
  for (const r of rows)
    await publishUserEvent(deps.pubsub, orgId, r.userId, { type: "notification.removed", id: r.id });
  for (const userId of new Set(rows.map((r) => r.userId))) await publishCounts(deps, orgId, userId);
}

/**
 * A group's open notifications describe something else now (an approval card whose first waiting request was
 * decided): each person's row gets what `pick` says for them, in place (no new count, no push, same order), or
 * is resolved when `pick` has nothing left for them.
 */
export async function retargetNotifications(
  deps: NotificationDeps,
  orgId: string,
  groupKey: string,
  pick: (userId: string) => { source: Partial<NotificationSource>; latest: NotificationLatest } | null,
): Promise<void> {
  const rows = await deps.db
    .select()
    .from(notifications)
    .where(and(eq(notifications.orgId, orgId), eq(notifications.groupKey, groupKey), isNull(notifications.doneAt)));
  const done: string[] = [];
  for (const r of rows) {
    const next = pick(r.userId);
    if (!next) {
      done.push(r.userId);
      continue;
    }
    const [row] = await deps.db
      .update(notifications)
      .set({ source: { ...r.source, ...next.source }, latest: compact({ ...r.latest, ...next.latest }) })
      .where(eq(notifications.id, r.id))
      .returning();
    if (row)
      await publishUserEvent(deps.pubsub, orgId, r.userId, {
        type: "notification.upserted",
        notification: notificationView(row),
      });
  }
  if (done.length) await resolveNotifications(deps, orgId, { groupKey, userIds: done });
}

/**
 * A reminder: a group's open notifications come back unread and on top, `latest` patched, and go to the person's
 * devices once more (`push.send` keyed by `key`, so once per reminder). Rows done meanwhile stay done. `to`: only
 * these people's rows, and only the ones they have not read (who read it is not asked twice).
 */
export async function remindNotifications(
  deps: NotificationDeps,
  orgId: string,
  groupKey: string,
  latest: NotificationLatest,
  key: string,
  to?: string[],
): Promise<number> {
  if (to && to.length === 0) return 0;
  const now = nowOf(deps);
  const rows = await deps.db
    .update(notifications)
    .set({ readAt: null, updatedAt: now, latest: sql`${notifications.latest} || ${JSON.stringify(latest)}::jsonb` })
    .where(
      and(
        eq(notifications.orgId, orgId),
        eq(notifications.groupKey, groupKey),
        isNull(notifications.doneAt),
        to ? inArray(notifications.userId, to) : undefined,
        to ? isNull(notifications.readAt) : undefined,
      ),
    )
    .returning();
  for (const row of rows) {
    const prefs = await readNoticePrefs(deps.db, orgId, row.userId);
    if (!(row.snoozedUntil && row.snoozedUntil.getTime() > now.getTime()))
      await publishUserEvent(deps.pubsub, orgId, row.userId, {
        type: "notification.upserted",
        notification: notificationView(row),
        alert: notificationAlertsOn(prefs, row),
      });
    await publishCounts(deps, orgId, row.userId);
    await enqueuePush(deps.db, row, now, prefs, `push.send:${row.id}:${key}`).catch(() => false);
  }
  return rows.length;
}

/**
 * An open notification can change quietly. A `freshKey` identifies a new event: the row returns unread,
 * and device alerts deduplicate by that key.
 */
export async function rewriteNotification(
  deps: NotificationDeps,
  id: string,
  next: {
    count: number;
    source: NotificationSource;
    latest: NotificationLatest;
    freshKey?: string;
    unread?: boolean;
    quiet?: boolean;
  },
): Promise<void> {
  const seen = sql`coalesce(${notifications.latest}->'freshActivityKeys', '[]'::jsonb)`;
  const key = next.freshKey;
  const latest = JSON.stringify(compact(next.latest));
  const [row] = await deps.db
    .update(notifications)
    .set({
      count: next.count,
      source: compact(next.source) as Record<string, unknown>,
      latest: sql`${latest}::jsonb || jsonb_build_object('freshActivityKeys',
        ${key ? sql`${seen} || jsonb_build_array(${key}::text)` : seen})`,
      ...(next.freshKey || next.unread ? { readAt: null, updatedAt: nowOf(deps) } : {}),
    })
    .where(
      and(eq(notifications.id, id), isNull(notifications.doneAt), key ? sql`not (${seen} ? ${key}::text)` : undefined),
    )
    .returning();
  if (row) await publishRow(deps, row, !next.quiet && Boolean(next.freshKey || next.unread), next.freshKey);
}

export const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * Snoozed notifications whose time came (worker, every 30 s): back in the inbox on top and unread, as "Volto a avisar"
 * promised, so they reach the person as a new one does (the island and its sound, the desktop banner, one more push
 * keyed by this wake). An approval the person may no longer decide stays out.
 */
export async function wakeSnoozedNotifications(deps: NotificationDeps): Promise<number> {
  const now = nowOf(deps);
  const rows = await deps.db
    .update(notifications)
    // A reminder's count of what else waited (`still`) was that day's: the wake's push is this item's own.
    .set({ snoozedUntil: null, updatedAt: now, latest: sql`${notifications.latest} - 'still'` })
    .where(and(lte(notifications.snoozedUntil, now), isNull(notifications.doneAt)))
    .returning();
  const users = new Map<string, string>();
  for (const woke of rows) {
    users.set(`${woke.orgId}:${woke.userId}`, woke.orgId);
    if (woke.kind === "approval" || woke.groupKey.startsWith("support:")) {
      const [still] = await deps.db
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(eq(notifications.id, woke.id), supportNoticeVisible(), stillDecides(woke.orgId, woke.userId)));
      if (!still) continue;
    }
    const r = woke.readAt ? await unreadAgain(deps.db, woke) : woke;
    const prefs = await readNoticePrefs(deps.db, r.orgId, r.userId);
    await publishUserEvent(deps.pubsub, r.orgId, r.userId, {
      type: "notification.upserted",
      notification: notificationView(r),
      alert: notificationAlertsOn(prefs, r),
    });
    await enqueuePush(deps.db, r, now, prefs, `push.send:${r.id}:woke:${now.getTime()}`).catch(() => false);
  }
  for (const [key, orgId] of users) await publishCounts(deps, orgId, key.slice(orgId.length + 1));
  return rows.length;
}

/** A read row unread again, unless a newer unread row of its group holds the group's one open slot. */
async function unreadAgain(db: Database, row: Row): Promise<Row> {
  try {
    const [back] = await db.update(notifications).set({ readAt: null }).where(eq(notifications.id, row.id)).returning();
    return back ?? row;
  } catch {
    return row;
  }
}

// ── Reading ───────────────────────────────────────────────────────────────────

/**
 * An approval stays only while the person may still decide it (`decidableBySql`, the rule `decideApproval` applies).
 * Checked on read, so a role or a key taken away by any path takes the row with it.
 */
function stillDecides(orgId: string | SQL, userId: string): SQL {
  return or(
    ne(notifications.kind, "approval"),
    sql`exists (select 1 from ${schema.approvals} where ${schema.approvals.orgId} = ${orgId}
      and ${schema.approvals.id} = (${notifications.source}->>'approvalId')::uuid and ${decidableBySql(userId)})`,
  ) as SQL;
}

/** Not done, not snoozed into the future, and still the person's to see. */
function visible(orgId: string | string[], userId: string, now: Date): SQL {
  return and(
    Array.isArray(orgId) ? inArray(notifications.orgId, orgId) : eq(notifications.orgId, orgId),
    eq(notifications.userId, userId),
    isNull(notifications.doneAt),
    or(isNull(notifications.snoozedUntil), lte(notifications.snoozedUntil, now)),
    supportNoticeVisible(),
    stillDecides(Array.isArray(orgId) ? sql`${notifications.orgId}` : orgId, userId),
  ) as SQL;
}

/** The inbox's own rule for what a person sees, for the lists built on it (`waiting.ts`). */
export const inboxVisible = visible;

function directSignal() {
  return or(
    inArray(notifications.kind, [
      ...MENTION_KINDS,
      "issue_assigned",
      "run_failed",
      "agent_unreached",
      "message_reminder",
      "mail_domain",
      "mail_paused",
      "mail_unanswered",
    ]),
    sql`${notifications.latest}->>'directReply' = 'true'`,
    sql`${notifications.latest}->>'mentioned' = 'true'`,
  );
}
function filterSql(filter: NotificationFilter): SQL | undefined {
  switch (filter) {
    case "forYou":
      return and(sql`${notifications.kind} <> 'proposal_waiting'`, or(eq(notifications.waiting, true), directSignal()));
    case "following":
      return and(eq(notifications.waiting, false), sql`not coalesce(${directSignal()}, false)`);
    case "mentions":
      return inArray(notifications.kind, MENTION_KINDS);
    case "updates":
      return sql`not ${notifications.waiting} and not (${inArray(notifications.kind, MENTION_KINDS)})`;
    case "waiting":
      return eq(notifications.waiting, true);
    case "unread":
      return isNull(notifications.readAt);
    case "reactions":
      return eq(notifications.kind, "reaction");
    case "done":
      return undefined;
    default:
      return undefined;
  }
}

/** Marked done by the person, recently enough to list. */
function doneByMe(orgId: string, userId: string, now: Date): SQL {
  return and(
    eq(notifications.orgId, orgId),
    eq(notifications.userId, userId),
    supportNoticeVisible(),
    eq(notifications.doneByUser, true),
    gte(notifications.doneAt, new Date(now.getTime() - DONE_KEPT_MS)),
  ) as SQL;
}

/**
 * Opaque keyset cursor over `(waiting desc, updated_at desc, id desc)`; for "Concluídas", `(done_at desc, id desc)`
 * with a 0 in front.
 */
function encodeCursor(r: Row, done: boolean) {
  const at = done ? (r.doneAt ?? r.updatedAt) : r.updatedAt;
  return Buffer.from(JSON.stringify([!done && r.waiting ? 1 : 0, at.toISOString(), r.id])).toString("base64url");
}

function decodeCursor(cursor: string): [number, Date, string] {
  try {
    const [w, u, id] = JSON.parse(Buffer.from(cursor, "base64url").toString()) as [unknown, unknown, unknown];
    const at = new Date(String(u));
    if ((w !== 0 && w !== 1) || Number.isNaN(at.getTime()) || typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id))
      throw new Error("bad cursor");
    return [w, at, id];
  } catch {
    throw new ValidationError("Invalid cursor", "notifications.bad_cursor");
  }
}

async function countsOf(db: Database, orgId: string, userId: string, now: Date): Promise<NotificationCounts> {
  const [row] = await db
    .select({
      all: sql<number>`count(*)::int`,
      mentions: sql<number>`(count(*) filter (where ${inArray(notifications.kind, MENTION_KINDS)}))::int`,
      waiting: sql<number>`(count(*) filter (where ${notifications.waiting}))::int`,
      unread: sql<number>`(count(*) filter (where ${notifications.readAt} is null))::int`,
      updates: sql<number>`(count(*) filter (where ${filterSql("updates")}))::int`,
      reactions: sql<number>`(count(*) filter (where ${notifications.kind} = 'reaction'))::int`,
    })
    .from(notifications)
    .where(visible(orgId, userId, now));
  return {
    all: Number(row?.all ?? 0),
    mentions: Number(row?.mentions ?? 0),
    waiting: Number(row?.waiting ?? 0),
    unread: Number(row?.unread ?? 0),
    updates: Number(row?.updates ?? 0),
    reactions: Number(row?.reactions ?? 0),
  };
}

/** The inbox: waiting first, then newest; with the counts of every filter (the same visible set). */
export async function listNotifications(
  deps: NotificationDeps,
  userId: string,
  orgId: string,
  options: { scope?: string; filter?: NotificationFilter; cursor?: string | null; limit?: number } = {},
): Promise<{ items: NotificationView[]; counts: NotificationCounts; nextCursor: string | null }> {
  const { db } = deps;
  await requirePermission(db, userId, orgId, "read");
  const now = nowOf(deps);
  const filter = options.filter ?? "all";
  if (!NOTIFICATION_FILTERS.includes(filter)) throw new ValidationError("Unknown filter");
  const limit = Math.max(1, Math.min(options.limit ?? 50, MAX_PAGE));
  const after = options.cursor ? decodeCursor(options.cursor) : null;
  // Narrow the authorized inbox before pagination. No channel or actor lookup is needed here.
  const scope = options.scope;
  const subset = !scope
    ? undefined
    : scope === "threads"
      ? sql`${notifications.source}->>'threadId' is not null`
      : scope.startsWith("channel:")
        ? sql`${notifications.source}->>'channelId' = ${scope.slice(8)}`
        : scope === "tracked"
          ? sql`exists(select 1 from ${schema.organizationMembers} pref where pref.org_id=${orgId} and pref.user_id=${userId} and pref.chat_prefs->'tracking'->>${notifications.id}::text='true')`
          : sql`${notifications.actors} @> ${JSON.stringify([{ type: scope.split(":")[0], ...(scope.includes(":") ? { id: scope.slice(scope.indexOf(":") + 1) } : {}) }])}::jsonb`;
  const done = filter === "done";
  const [rows, counts] = await Promise.all([
    done
      ? db
          .select()
          .from(notifications)
          .where(
            and(
              subset,
              doneByMe(orgId, userId, now),
              after
                ? sql`(${notifications.doneAt}, ${notifications.id}) < (${after[1].toISOString()}::timestamptz, ${after[2]}::uuid)`
                : undefined,
            ),
          )
          .orderBy(desc(notifications.doneAt), desc(notifications.id))
          .limit(limit + 1)
      : db
          .select()
          .from(notifications)
          .where(
            and(
              filter === "snoozed"
                ? and(
                    eq(notifications.orgId, orgId),
                    eq(notifications.userId, userId),
                    isNull(notifications.doneAt),
                    gt(notifications.snoozedUntil, now),
                    supportNoticeVisible(),
                    stillDecides(orgId, userId),
                  )
                : visible(orgId, userId, now),
              subset,
              filterSql(filter),
              after
                ? sql`(${notifications.waiting}, ${notifications.updatedAt}, ${notifications.id}) < (${after[0] === 1}::boolean, ${after[1].toISOString()}::timestamptz, ${after[2]}::uuid)`
                : undefined,
            ),
          )
          .orderBy(desc(notifications.waiting), desc(notifications.updatedAt), desc(notifications.id))
          .limit(limit + 1),
    countsOf(db, orgId, userId, now),
  ]);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map(notificationView),
    counts,
    nextCursor: rows.length > limit && last ? encodeCursor(last, done) : null,
  };
}

/** Match the client conversationKey across the entire inbox, including unloaded pages.
 * An outstanding decision still needs attention after its message has been read. */
export async function badgeCounts(db: Database, orgId: string, userId: string, now: Date) {
  const [row] = await db
    .select(badgeColumns())
    .from(notifications)
    .where(visible(orgId, userId, now));
  return badgeOf(row);
}

/**
 * `badgeCounts` of several people, read once. An approval counts only for who may still decide it, which is asked of
 * one person at a time: whoever has one open is counted on their own.
 */
async function badgeCountsOf(db: Database, orgId: string, userIds: string[], now: Date) {
  const rows = await db
    .select({
      userId: notifications.userId,
      approvals: sql<number>`(count(*) filter (where ${notifications.kind} = 'approval'))::int`,
      ...badgeColumns(),
    })
    .from(notifications)
    .where(
      and(
        eq(notifications.orgId, orgId),
        inArray(notifications.userId, userIds),
        isNull(notifications.doneAt),
        or(isNull(notifications.snoozedUntil), lte(notifications.snoozedUntil, now)),
      ),
    )
    .groupBy(notifications.userId);
  const byUser = new Map(rows.map((r) => [r.userId, r]));
  const out = new Map<string, ReturnType<typeof badgeOf>>();
  for (const userId of userIds) {
    const row = byUser.get(userId);
    out.set(userId, Number(row?.approvals ?? 0) > 0 ? await badgeCounts(db, orgId, userId, now) : badgeOf(row));
  }
  return out;
}

const badgeOf = (row: { unread: number; waiting: number; attention: number } | undefined) => ({
  unread: Number(row?.unread ?? 0),
  waiting: Number(row?.waiting ?? 0),
  attention: Number(row?.attention ?? 0),
});

function badgeColumns() {
  const s = notifications.source;
  const key = sql`case
    when ${notifications.kind} = 'catch_up_closed' then 'notice:' || ${notifications.id}
    else coalesce('thread:' || (${s}->>'threadId'), 'issue:' || (${s}->>'issueId'),
      'dm:' || (${s}->>'dmId'), case when ${s}->>'channelId' is not null then 'thread:' || (${s}->>'messageId') end,
      'notice:' || ${notifications.id}) end`;
  const attention = and(
    sql`${notifications.kind} <> 'proposal_waiting'`,
    or(eq(notifications.waiting, true), and(isNull(notifications.readAt), directSignal())),
  );
  return {
    unread: sql<number>`(count(*) filter (where ${notifications.readAt} is null))::int`,
    waiting: sql<number>`(count(*) filter (where ${notifications.waiting}))::int`,
    attention: sql<number>`(count(distinct ${key}) filter (where ${attention}))::int`,
  };
}

export async function notificationCounts(deps: NotificationDeps, userId: string, orgId: string) {
  await requirePermission(deps.db, userId, orgId, "read");
  return badgeCounts(deps.db, orgId, userId, nowOf(deps));
}

/**
 * Unread and waiting in every workspace the person reads, in one call: the apps list workspaces from several servers
 * with their unread counts, one request per server instead of one per workspace (ADR 0154).
 */
export async function notificationCountsByOrg(
  deps: NotificationDeps,
  userId: string,
): Promise<{ orgId: string; unread: number; waiting: number }[]> {
  const now = nowOf(deps);
  const memberships = (await listMemberships(deps.db, userId)).filter((m) => m.permissions.has("read"));
  if (!memberships.length) return [];
  const rows = await deps.db
    .select({
      orgId: notifications.orgId,
      unread: sql<number>`(count(*) filter (where ${notifications.readAt} is null))::int`,
      waiting: sql<number>`(count(*) filter (where ${notifications.waiting}))::int`,
    })
    .from(notifications)
    .where(
      visible(
        memberships.map((m) => m.orgId),
        userId,
        now,
      ),
    )
    .groupBy(notifications.orgId);
  const byOrg = new Map(rows.map((row) => [row.orgId, row]));
  return memberships.map(({ orgId }) => byOrg.get(orgId) ?? { orgId, unread: 0, waiting: 0 });
}

async function publishCounts(deps: NotificationDeps, orgId: string, userId: string, refreshUnread = false) {
  // What waits on them moved (a request made, answered, dismissed, snoozed): their phone's Live Activity too (ADR 0210).
  await queueLiveActivity(deps.db, userId).catch(() => {});
  if (!deps.pubsub) return;
  const c = await badgeCounts(deps.db, orgId, userId, nowOf(deps)).catch(() => null);
  if (c)
    await publishUserEvent(deps.pubsub, orgId, userId, {
      type: "notification.counts",
      ...(refreshUnread ? { refreshUnread } : {}),
      attention: c.attention,
      unread: c.unread,
      waiting: c.waiting,
    });
}

// ── The person's actions ──────────────────────────────────────────────────────

async function mine(deps: NotificationDeps, userId: string, orgId: string, id: string) {
  await requirePermission(deps.db, userId, orgId, "read");
  const [row] = await deps.db
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.id, id),
        eq(notifications.orgId, orgId),
        eq(notifications.userId, userId),
        supportNoticeVisible(),
        stillDecides(orgId, userId),
      ),
    );
  if (!row) throw new NotFoundError("Notification not found");
  return row;
}

/**
 * Applies a change to one of the person's notifications. Bringing a row back
 * to "unread, not done" while another open row of its group exists would
 * break the one-open-row rule: then nothing changes.
 */
async function change(deps: NotificationDeps, row: Row, set: Partial<typeof notifications.$inferInsert>) {
  try {
    const [updated] = await deps.db.update(notifications).set(set).where(eq(notifications.id, row.id)).returning();
    return updated ?? row;
  } catch {
    return row;
  }
}

/** A successful quote answers one validated message. Never move the channel or thread cursor. */
export async function readQuotedMessage(
  deps: NotificationDeps,
  orgId: string,
  userId: string,
  channelId: string,
  messageId: string,
) {
  const rows = await deps.db.transaction(async (tx) => {
    const changed = await tx
      .update(notifications)
      .set({ readAt: nowOf(deps) })
      .where(
        and(
          eq(notifications.orgId, orgId),
          eq(notifications.userId, userId),
          isNull(notifications.doneAt),
          isNull(notifications.readAt),
          sql`${notifications.source}->>'channelId' = ${channelId}`,
          sql`${notifications.source}->>'messageId' = ${messageId}`,
          eq(notifications.count, 1),
        ),
      )
      .returning();
    await setInboxReads(tx, orgId, userId, [{ source: { channelId, messageId } }]);
    return changed;
  });
  for (const row of rows)
    await publishUserEvent(deps.pubsub, orgId, userId, {
      type: "notification.upserted",
      notification: notificationView(row),
      alert: false,
    });
  await publishCounts(deps, orgId, userId, true);
}

/** Lock before changing a merged item. A reply arriving since it was displayed must stay unread. */
async function handleItem(deps: NotificationDeps, row: Row, done: boolean, through?: string) {
  return deps.db.transaction(async (tx) => {
    const [current] = await tx.select().from(notifications).where(eq(notifications.id, row.id)).for("update");
    if (!current) throw new NotFoundError("Notification not found");
    const target = through ?? row.source.messageId;
    if (target && target !== current.source.messageId) {
      const index = current.priorMessageIds.indexOf(String(target));
      if (index >= 0)
        await setInboxReads(tx, row.orgId, row.userId, [
          {
            source: { channelId: current.source.channelId },
            priorMessageIds: current.priorMessageIds.slice(0, index + 1),
          },
        ]);
      return current;
    }
    const now = nowOf(deps);
    const [changed] = await tx
      .update(notifications)
      .set({
        readAt: current.readAt ?? now,
        ...(done ? { doneAt: current.doneAt ?? now, doneByUser: true } : {}),
      })
      .where(eq(notifications.id, row.id))
      .returning();
    if (!changed) throw new NotFoundError("Notification not found");
    await setInboxReads(tx, row.orgId, row.userId, [changed]);
    return changed;
  });
}

export async function markNotificationRead(
  deps: NotificationDeps,
  userId: string,
  orgId: string,
  id: string,
  read: boolean,
  through?: string,
): Promise<NotificationView> {
  const row = await mine(deps, userId, orgId, id);
  const updated = read ? await handleItem(deps, row, false, through) : await change(deps, row, { readAt: null });
  if (!read && !updated.readAt) await setInboxReads(deps.db, orgId, userId, [updated], false);
  const view = notificationView(updated);
  // The person's own change (an undo too) is not news: no island, sound or banner.
  if (!updated.doneAt) {
    await publishUserEvent(deps.pubsub, orgId, userId, {
      type: "notification.upserted",
      notification: view,
      alert: false,
    });
  }
  await publishCounts(deps, orgId, userId, Boolean(updated.source.messageId));
  return view;
}

/** "Concluir" (out of the inbox, into "Concluídas") or its undo ("Mover de volta"). */
export async function markNotificationDone(
  deps: NotificationDeps,
  userId: string,
  orgId: string,
  id: string,
  done: boolean,
  through?: string,
): Promise<NotificationView> {
  const row = await mine(deps, userId, orgId, id);
  let updated = done
    ? await handleItem(deps, row, true, through)
    : await change(deps, row, { doneAt: null, doneByUser: false });
  // A newer unread row of the same group holds the open-group slot (notifications_open_group):
  // the restored one comes back read, which the index allows.
  if (!done && updated.doneAt)
    updated = await change(deps, row, { doneAt: null, doneByUser: false, readAt: row.readAt ?? nowOf(deps) });
  const view = notificationView(updated);
  await publishUserEvent(
    deps.pubsub,
    orgId,
    userId,
    updated.doneAt
      ? { type: "notification.removed", id: row.id }
      : // Back by the person's hand ("Mover de volta", an undo): not news, so no island, sound or banner.
        { type: "notification.upserted", notification: view, alert: false },
  );
  await publishCounts(deps, orgId, userId, Boolean(updated.source.messageId));
  return view;
}

/**
 * "Lembrar depois": hidden until `until`, then back on top (`notification.upserted`).
 * `until: null` undoes it: back in the inbox now, nothing else changes.
 */
export async function snoozeNotification(
  deps: NotificationDeps,
  userId: string,
  orgId: string,
  id: string,
  until: Date | null,
): Promise<NotificationView> {
  if (until === null) {
    const row = await mine(deps, userId, orgId, id);
    const updated = await change(deps, row, { snoozedUntil: null });
    const view = notificationView(updated);
    // Undone by the person: not news, so no island, sound or banner.
    if (!updated.doneAt) {
      await publishUserEvent(deps.pubsub, orgId, userId, {
        type: "notification.upserted",
        notification: view,
        alert: false,
      });
    }
    await publishCounts(deps, orgId, userId);
    return view;
  }
  if (Number.isNaN(until.getTime())) throw new ValidationError("Invalid date", "notifications.bad_snooze");
  const now = nowOf(deps);
  if (until.getTime() <= now.getTime())
    throw new ValidationError("Pick a time in the future", "notifications.snooze_in_past");
  if (until.getTime() - now.getTime() > MAX_SNOOZE_MS)
    throw new ValidationError("At most a year ahead", "notifications.snooze_too_far");
  const row = await mine(deps, userId, orgId, id);
  const updated = await change(deps, row, { snoozedUntil: until });
  await publishUserEvent(deps.pubsub, orgId, userId, { type: "notification.removed", id: row.id });
  await publishCounts(deps, orgId, userId);
  return notificationView(updated);
}

/** "Marcar tudo como lido" (in a filter): the ids changed, for the undo. */
export async function markAllNotificationsRead(
  deps: NotificationDeps,
  userId: string,
  orgId: string,
  filter: NotificationFilter = "all",
): Promise<{ ids: string[] }> {
  await requirePermission(deps.db, userId, orgId, "read");
  if (!NOTIFICATION_FILTERS.includes(filter)) throw new ValidationError("Unknown filter");
  // What is done is out of the inbox: nothing there to mark.
  if (filter === "done" || filter === "snoozed") return { ids: [] };
  const now = nowOf(deps);
  const { rows, refresh } = await deps.db.transaction(async (tx) => {
    const rows = await tx
      .update(notifications)
      .set({ readAt: now })
      .where(and(visible(orgId, userId, now), filterSql(filter), isNull(notifications.readAt)))
      .returning({
        id: notifications.id,
        source: notifications.source,
        priorMessageIds: notifications.priorMessageIds,
      });
    return { rows, refresh: await setInboxReads(tx, orgId, userId, rows) };
  });
  if (rows.length > 0) await publishCounts(deps, orgId, userId, refresh);
  return { ids: rows.map((r) => r.id) };
}

/**
 * "Concluir todas" (in a filter): each row goes to "Concluídas" as with "Concluir". What waits on the person (an
 * approval, a question) stays until it is answered. The ids changed, for the undo (`markNotificationDone(…, false)`).
 */
export async function markAllNotificationsDone(
  deps: NotificationDeps,
  userId: string,
  orgId: string,
  filter: NotificationFilter = "all",
): Promise<{ ids: string[] }> {
  await requirePermission(deps.db, userId, orgId, "read");
  if (!NOTIFICATION_FILTERS.includes(filter)) throw new ValidationError("Unknown filter");
  if (filter === "done" || filter === "snoozed" || filter === "waiting") return { ids: [] };
  const now = nowOf(deps);
  const { rows, refresh } = await deps.db.transaction(async (tx) => {
    const rows = await tx
      .update(notifications)
      .set({ doneAt: now, doneByUser: true, readAt: sql`coalesce(${notifications.readAt}, now())` })
      .where(and(visible(orgId, userId, now), filterSql(filter), eq(notifications.waiting, false)))
      .returning({
        id: notifications.id,
        source: notifications.source,
        priorMessageIds: notifications.priorMessageIds,
      });
    return { rows, refresh: await setInboxReads(tx, orgId, userId, rows) };
  });
  for (const r of rows) await publishUserEvent(deps.pubsub, orgId, userId, { type: "notification.removed", id: r.id });
  if (rows.length > 0) await publishCounts(deps, orgId, userId, refresh);
  return { ids: rows.map((r) => r.id) };
}

export async function settleRoutinePlanWaits(
  deps: NotificationDeps,
  orgId: string,
  routineId: string,
  overRunId: string | null = null,
) {
  // A row without `routineIds` is from before one row spoke for a plan: it is its one routine's.
  const listed = sql`coalesce(${notifications.latest}->'routineIds', jsonb_build_array(${notifications.source}->'routineId')) ? ${routineId}`;
  const open = and(
    eq(notifications.orgId, orgId),
    eq(notifications.kind, "routine_waiting_plan"),
    isNull(notifications.doneAt),
    listed,
  );
  const rows = await deps.db.select({ id: notifications.id }).from(notifications).where(open);
  for (const { id } of rows) {
    await deps.db.transaction(async (tx) => {
      const d = { ...deps, db: tx };
      const [row] = await tx
        .select()
        .from(notifications)
        .where(and(open, eq(notifications.id, id)))
        .for("update");
      if (!row) return;
      // Read under the lock: one that parks after this read joins the row after this write.
      const waits = await routinePlanWaits(tx, orgId, routineId);
      if (waits.some((w) => w.runId !== overRunId && (w.group === null || w.group === row.groupKey))) return;
      const left = ((row.latest as NotificationLatest).routineIds ?? []).filter((r) => r !== routineId);
      const waiting = left.length
        ? await tx
            .select({ id: routines.id, name: routines.name, agentId: routines.agentId })
            .from(routines)
            .where(inArray(routines.id, left))
        : [];
      const inOrder = left.flatMap((r) => waiting.find((w) => w.id === r) ?? []);
      const newest = inOrder.at(-1);
      if (!newest) {
        await resolveNotifications(d, orgId, { ids: [id] });
        return;
      }
      const [kept] = await tx
        .update(notifications)
        .set({
          count: inOrder.length,
          actors: inOrder.reduce<NotificationActor[]>(
            (list, r) => mergeActors({ type: "agent", id: r.agentId }, list),
            [],
          ),
          source: { ...row.source, routineId: newest.id, label: newest.name },
          latest: { ...row.latest, title: newest.name, routineIds: inOrder.map((r) => r.id) },
        })
        .where(eq(notifications.id, id))
        .returning();
      if (kept) await publishRefreshed(d, kept);
    });
  }
}

export async function requoteNotifications(
  deps: NotificationDeps,
  message: Pick<
    Message,
    "id" | "orgId" | "channelId" | "threadId" | "body" | "meta" | "deletedAt" | "mentionedUserIds"
  >,
  cards: readonly string[] = [],
): Promise<void> {
  const { id, orgId } = message;
  const words = wordsGone(message) ? null : readableBody(message.body, message.meta);
  const mentions = [`mention:${id}`, `mention:issue-comment:${id}`];
  const alone = [...mentions, `dm:${id}`, `reaction:${id}`, `direct_reply:${id}`];
  /** One that may stand for several messages. */
  const merged = (group: string) => /^(thread|agent_reply|issue-comments):/.test(group);
  // By group key alone, which has an index; a merged item's is its thread's or its task's.
  const keys = sql`${notifications.groupKey} in (select unnest(${`{${[...alone, ...cards, `thread:${message.threadId ?? id}`].join(",")}}`}::text[])
    union all select 'issue-comments:' || i.id from ${schema.issues} i
      where i.org_id = ${orgId}::uuid and i.conversation_channel_id = ${message.channelId}::uuid)`;
  const rows = await deps.db
    .select()
    .from(notifications)
    .where(and(eq(notifications.orgId, orgId), keys, sql`${notifications.source}->>'messageId' = ${id}`));
  const counted = new Set<string>();
  for (const r of rows) {
    const gone =
      words === null
        ? !merged(r.groupKey) || r.count <= 1
        : mentions.includes(r.groupKey) && !message.mentionedUserIds.includes(r.userId);
    if (gone) {
      await deps.db.delete(notifications).where(eq(notifications.id, r.id));
      await publishUserEvent(deps.pubsub, orgId, r.userId, { type: "notification.removed", id: r.id });
      counted.add(r.userId);
      continue;
    }
    const { text: _, quote: __, media, meta, ...rest } = r.latest;
    const latest =
      words === null
        ? rest
        : r.kind === "reaction"
          ? { ...r.latest, quote: notificationSnippet(words, 140) }
          : { ...rest, media, meta, text: notificationSnippet(words) };
    const [row] = await deps.db
      .update(notifications)
      .set({ latest: compact(latest) })
      .where(eq(notifications.id, r.id))
      .returning();
    if (row && !row.doneAt) await publishRow(deps, row);
  }
  for (const userId of counted) await publishCounts(deps, orgId, userId);
}

/**
 * What a thread's items call it: its title, else its first message's words. Undefined: it has neither, or they are
 * sealed. `hold`: a change of its name that isn't committed yet is waited for, and in a transaction one that comes now
 * waits for it.
 */
export async function threadLabel(
  db: Executor,
  orgId: string,
  rootId: string,
  { hold = false }: { hold?: boolean } = {},
): Promise<string | undefined> {
  const named = db
    .select({ title: threads.title })
    .from(threads)
    .where(and(eq(threads.orgId, orgId), eq(threads.rootMessageId, rootId)));
  const [t] = await (hold ? named.for("share") : named);
  if (t?.title) return t.title;
  const first = db
    .select({ body: messages.body, meta: messages.meta })
    .from(messages)
    .where(and(eq(messages.orgId, orgId), eq(messages.id, rootId)));
  const [root] = await (hold ? first.for("share") : first);
  return root && !isConfidential(root.meta)
    ? notificationSnippet(readableBody(root.body, root.meta), 80) || undefined
    : undefined;
}

/** The items of a thread, the done ones too, call it what it is called now, by the rule of a new one. */
export async function relabelThread(
  deps: NotificationDeps,
  { orgId, channelId, id }: Pick<Message, "orgId" | "channelId" | "id">,
): Promise<void> {
  const [channel] = await deps.db
    .select({ kind: channels.kind, name: channels.name })
    .from(channels)
    .where(eq(channels.id, channelId));
  const label = (await threadLabel(deps.db, orgId, id)) ?? (channel?.kind === "channel" ? channel.name : undefined);
  await relabelNotifications(
    deps,
    orgId,
    sql`${notifications.groupKey} in (select ${`thread:${id}`} union all select 'mention:' || r.id from ${messages} r
        where r.org_id = ${orgId}::uuid and r.thread_id = ${id}::uuid and cardinality(r.mentioned_user_ids) > 0)
      and ${notifications.source}->>'artifactId' is null`,
    label,
  );
}

/** Names what the matching items are in; nothing is counted or pushed again. */
export async function relabelNotifications(deps: NotificationDeps, orgId: string, which: SQL, label?: string) {
  const rows = await deps.db
    .update(notifications)
    .set({ source: sql`(${notifications.source} - 'label') || ${JSON.stringify(label ? { label } : {})}::jsonb` })
    .where(
      and(
        eq(notifications.orgId, orgId),
        which,
        sql`${notifications.source}->>'label' is distinct from ${label ?? null}::text`,
      ),
    )
    .returning();
  for (const row of rows) if (!row.doneAt) await publishRow(deps, row);
}
