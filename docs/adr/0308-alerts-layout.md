# 0308. Alerts layout for machine-sent notifications

- Status: Accepted
- Date: 2026-12-14
- Builds on ADR 0071, 0251, 0260, 0287 and 0295
- Code: engine `packages/engine/src/alerts.ts` (`upsertAlert`, `planAlertRules`, `matchAlertRules`,
  `getAlertSettings`, `setAlertSettings`), `alerts-schema.ts`, `notice-prefs.ts` (`alerts`), `jobs.ts`
  (`message.posted`), `messages.ts` (`postPersonMessage`), `integrations/mcp.ts` (`upsert_alert`); db migration
  `0470_alerts_layout` (`alert_settings`); server `routes/integration-api.ts`, `routes/app/forum.ts`; client
  `lib/alerts.ts`, `api/alerts.ts`; web `components/Alerts.tsx`, `Sidebar.tsx` (`AlertChannelRow`); phone
  `features/chat/Alerts.tsx`, `features/chats/ChatsScreen.tsx`

## Context

Monitors and business tools (CloudWatch, RDS and Beanstalk alarms, incidents, Stripe and payment alerts, sales,
sign-ups) post through integration apps into ordinary channels. Their messages look like the team's conversation, wake
the router, count as unread like a person's words, and a flapping alarm adds a line every minute. The team wants them
in their own place, quiet unless someone asked to be told, and one row per alert however often it repeats.

## Decision

### Layout

Channel `layout` (migration 0446) gains `alerts`. A channel manager switches to it, or creates a channel with it, as with
the forum layout (ADR 0295). The column is text, so no migration changes it. An alerts channel has no composer and the
server refuses a person's top-level message there: people comment inside an alert's thread. An alert's root is a
top-level app message with server-written `meta.forum` (its triage: status, assignee, pin) and `meta.alert` (key,
severity, source, state, count, first and last seen, occurred at, external link, history, the assigned agent). The
forum's post list, its triage route and its search title work on these roots unchanged. Forum automation rules never
run in an alerts channel.

Agents are never routed there by default. An alert's root is written without mentions, starts no run and queues no
`message.posted`, so its text wakes nobody. A comment's `message.posted` skips the router in an alerts channel: only an
agent a person names, or one a rule assigns, answers.

### Integration API

An app with posting access calls `PUT /api/v1/channels/{channelId}/alerts/{key}` with `title` (1 to 200 characters),
`content` (1 to 8,000), `severity` (`critical`, `warning` or `info`, default `info`), and optional `status`
(`firing` or `resolved`), `source` (1 to 60), `external_url` (HTTPS, no credentials) and `occurred_at` (ISO). The same
input is the `upsert_alert` tool on the integration app's `/mcp`. Both use ADR 0251's token, grants and rate limits.

- No `status`: a one-off event (a sale). The key's row is created, or updated in place with its count raised. It has no
  lifecycle.
- `firing`: a new key opens an alert. On an open alert with the same key it raises the count, updates the last seen time
  and the content in place, and adds no thread line. On a resolved alert, resolved by the source or by a person, it
  reopens it and adds a history line.
- `resolved`: resolves the alert and adds a history line. Resolving an unknown key, or a row a moderator deleted, is no
  error: it returns `resolved: false` and changes nothing.

The key is claimed in `forum_imports` under its own namespace, per app, channel and key, in the request's transaction,
so concurrent calls make one row and a deleted row is never recreated. A request whose digest (every field, with
`occurred_at`) equals the last applied one is a retry and changes nothing: a source sends `occurred_at` to make retries
safe. The answer is `{alert_id, channel_id, status, count, resolved}`, with `status` `firing`, `resolved` or `event`.

History lines (fired, reopened, resolved, the latest 50) live on the root's `meta.alert`, not as messages, so they never
notify, route, count as unread or ask for a thread assessment. The board shows them in the alert's detail beside its
thread of comments.

### Sidebar

A team's sidebar shows a block "Alerts" ("Alertas" in Spanish), the same for everyone, between Channels and Direct
messages, listing the alerts channels the person can see. It is closed by default and remembers each person's open or
closed choice, as other parts do. New activity there is a quiet dot on the row and on the closed header, never bold and
never a count. These channels feed no unread count: Unreads leaves them out, and the badges count only mentions, which
alert roots never carry. An alert that notified a person (below) is in their inbox like any notification. Muting a
channel hides its dot and, on the web, dims its row. The phone shows the same block on Conversas, closed by default, and leaves alerts channels
out of its rows and its badge. On the web a personal workspace keeps its single list.

### Board

Rows are compact, newest activity first (pinned first): a severity mark (critical red, warning amber, info neutral),
title, source, repeat count (`×12`), last seen as a relative time and a status badge (event, open, in progress,
resolved). Tabs Open, Resolved and All, and filters by source and severity. Opening a row shows its content, its
external link, the assigned agent and its history, and opens its thread. The forum's triage menu (status, assignee,
priority, pin, follow) works on each row. Web and phone.

### Push rules

Channel managers set ordered rules in the board's "Alert rules", stored in `alert_settings` (migration 0470) with the
manager who last changed them. A rule has a name, `enabled` (default false), conditions (events from fired, reopened,
resolved and repeated, at least one; optionally a set of severities and a set of sources, case insensitive) and one
action. With no rules, nothing is pushed.

The action `notify` names people and roles. Only the channel's people receive anything: people outside the channel are
refused when saving and skipped at delivery, and a role reaches its holders in the channel (the everyone role, all of
them). Fired and reopened notify once per transition: the notification's group key is the alert, the event and its
count, so a retried request or job notifies once. `repeated` is opt-in and throttled to at most one notification per
alert every 30 minutes. Delivery is the existing notification pipeline with a new kind, `alert`, in a new personal
category "Alerts", on by default, in each person's notification settings. A rule naming a person overrides the channel's
mute, which only quiets unread. It never overrides the person's category switch: with Alerts off, the notification is in
the inbox but reaches no device. In the mentions and requests mode (ADR 0287) an alert still reaches a device, as
something addressed to the person, unless Alerts is off.

Rules run with the authority of the manager who last saved them and stop when that person no longer manages the
channel, as forum rules do. Only the integration's events evaluate rules: no message, a person's or an agent's,
triggers one, so an agent's output never retriggers a rule.

### Agent rules

The same rules take a second action, "assign agent", which names a workspace agent that is a member of the channel. On
a matching event the agent is assigned to the alert and asked, in the alert's thread, to look at it: an automation line
by the app that names the agent, the path forum automation uses to ask a workspace agent. The checks are the forum's:
the rule's owner must manage the channel and may call agents, and the agent must be a workspace agent in the channel,
both when saving and when the event runs. At most one agent per alert: an alert with an agent asks nobody again, and the
first matching agent rule in order wins.

Agent rules run only when the rule is enabled and the channel's switch "Let rules assign agents" is on. The switch is
off by default, so agent rules can be prepared without effect.

## Consequences

- Monitors keep their noise in one place, one row per alert, and the team's channels stay for people.
- The forum list endpoint, triage and search serve both layouts, so alerts inherit their access checks. A forum post's
  external resolution flow does not apply: an alert has no `externalId`, so a person resolves it locally and the source
  reopens it by firing again.
- The integration apps help page gains a short paragraph on alerts, in English and Spanish.
- Alerts deleted by a moderator stay gone for their key. A source that needs them back uses a new key.

## Informational events and favorites

Channel managers can opt into `autoResolveInfo` in alert rules. The default is off. It records a new info event without an explicit status as resolved at creation, with both transitions in its history. Initial notification rules still run once. Existing items are untouched. An explicit firing signal opens or reopens an incident. Warnings and critical alerts are never automatically resolved.

The sidebar uses the channel context menu for alerts. Adding a favorite moves the bell row into Favorites and removing it restores it under Alerts.
