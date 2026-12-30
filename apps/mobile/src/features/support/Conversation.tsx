import { useTeam } from "@agenteschat/client";
import {
  type ActivitySource,
  describeActivity,
  needsLinkedActivity,
  useLinkedActivity,
} from "@agenteschat/client/lib/support-activity";
import { useAssistance } from "@agenteschat/client/lib/support-assistance";
import { type Composer, type DraftShelf, useComposer } from "@agenteschat/client/lib/support-composer";
import {
  type OpenCase,
  publicText,
  type Queue,
  refreshCurrentCase,
  successor,
  unresolvedFields,
  useCase,
  useLibrary,
  useMessageCopy,
  useReview,
  useTemplates,
} from "@agenteschat/client/lib/support-desk";
import { isBot, messageKind, nextDeadline, sender, timelineRows } from "@agenteschat/client/lib/support-presentation";
import { modes, type Part, type Target } from "@agenteschat/client/lib/support-types";
import { slaStatus } from "@agenteschat/client/lib/support-words";
import { useWriting } from "@agenteschat/client/lib/support-writing";
import { Fragment, memo, useCallback, useMemo, useState } from "react";
import { Keyboard, useWindowDimensions, View } from "react-native";
import {
  Button,
  GroupedList,
  GroupedRow,
  IconButton,
  Locked,
  SearchField,
  SkeletonList,
  Text,
  useFontScale,
  useTheme,
} from "@/ui";
import { LabeledInput } from "@/ui/LabeledInput";
import { SPACE } from "@/ui/rhythm";
import { SettingsPage } from "../settings/parts";
import { useNow } from "../shared/hooks";
import { Actions, NewMessage } from "./Actions";
import { Assistant } from "./Assistant";
import { Context } from "./Context";
import {
  Body,
  External,
  Facts,
  Field,
  FilterBar,
  Heading,
  join,
  More,
  Notice,
  Pick,
  Stack,
  useAction,
  useLabels,
  useStepBack,
} from "./common";
import { Review } from "./Review";
import { Formatting } from "./Writing";

type Props = {
  queue: Queue;
  target: Target;
  shelf: DraftShelf;
  outdated: boolean;
  close: () => void;
  follow: (id: string) => Promise<Target>;
};
const tabs = ["conversation", "details", "actions", "macros", "articles"] as const;
type Tab = (typeof tabs)[number];

type ActivityProps = { events: Part[]; now: number; source?: ActivitySource };
function EventRow({ part, now, changes }: { part: Part; now: number; changes?: ReturnType<typeof useLinkedActivity> }) {
  const { l, time, shortTime } = useLabels();
  const [open, expand] = useState(false);
  const { label, summary, facts } = describeActivity(l, time, part, changes?.(part));
  const title = join(part.author, label);
  const at = shortTime(part.at, now);
  if (!facts.length)
    return (
      <Text variant="caption" tone="muted">
        {join(title, summary, at)}
      </Text>
    );
  return (
    <View>
      <GroupedRow
        label={title}
        labelLines={0}
        subLines={0}
        sub={join(summary, at)}
        expanded={open}
        onPress={() => expand(!open)}
      />
      {open ? (
        <View style={{ paddingHorizontal: SPACE[4], paddingBottom: SPACE[3], gap: SPACE[2] }}>
          {facts.map((fact) => (
            <View key={fact.label}>
              <Text variant="caption" tone="muted">
                {fact.label}
              </Text>
              <Text selectable>{fact.value}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}
function EventRows({ events, now, source }: ActivityProps) {
  if (needsLinkedActivity(events, source)) return <LinkedRows events={events} now={now} source={source} />;
  return events.map((p) => <EventRow part={p} key={p.id} now={now} />);
}
function LinkedRows({ events, now, source }: Required<ActivityProps>) {
  const changes = useLinkedActivity(source);
  return events.map((p) => <EventRow part={p} key={p.id} changes={changes} now={now} />);
}
function Activity({ events, now, source }: ActivityProps) {
  const { l, shortTime } = useLabels();
  const [expanded, expand] = useState(false);
  const first = events[0];
  if (!first) return null;
  return (
    <View style={{ gap: SPACE[1] }}>
      {events.length > 1 ? (
        <Button
          size="sm"
          wrap
          variant="text"
          expanded={expanded}
          label={join(l("providerActivity"), events.length, shortTime(first.at, now))}
          onPress={() => expand(!expanded)}
        />
      ) : null}
      {expanded || events.length === 1 ? <EventRows events={events} now={now} source={source} /> : null}
    </View>
  );
}

function HistoryMessage({
  part: p,
  now,
  collapse,
  translate,
  copy,
}: {
  part: Part;
  now: number;
  collapse?: boolean;
  translate?: (body: string) => void;
  copy?: (p: Part) => void;
}) {
  const { colors } = useTheme();
  const { l, label, shortTime } = useLabels();
  const [expanded, expand] = useState(false);
  const kind = messageKind(p);
  const note = kind === "note";
  const staff = kind === "staff";
  const bot = staff && !p.redacted && isBot(p);
  const fold = collapse && bot;
  const author = sender(l, p);
  const at = shortTime(p.at, now);
  return (
    <View
      style={{
        alignSelf: note ? "stretch" : staff ? "flex-end" : "flex-start",
        maxWidth: note ? "100%" : "92%",
        borderRadius: 16,
        padding: SPACE[3],
        gap: SPACE[1],
        backgroundColor: note ? colors.warnSoft : staff ? colors.bubble : colors.raised,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[1] }}>
        <View style={{ flexShrink: 1 }}>
          {fold ? (
            <Button
              wrap
              variant="text"
              label={join(author, l("botMessage"), at, l(expanded ? "collapse" : "expand"))}
              onPress={() => expand(!expanded)}
            />
          ) : (
            <Text variant="caption" tone="muted">
              {join(
                author,
                note ? l("note") : bot ? l("botReply") : null,
                !p.redacted && p.delivery && label(p.delivery),
                at,
              )}
            </Text>
          )}
        </View>
        {copy && publicText(p) && (!fold || expanded) ? (
          <IconButton small icon="mail" label={l("copyAsEmail")} onPress={() => copy(p)} />
        ) : null}
        {translate && !p.redacted && p.body && (!fold || expanded) ? (
          <IconButton small icon="globe" label={l("translate")} onPress={() => translate(p.body)} />
        ) : null}
      </View>
      {!p.redacted && (!fold || expanded) ? (
        <>
          {p.body ? <Text selectable>{p.body}</Text> : null}
          {p.tags?.length ? (
            <Text variant="caption" tone="muted">
              {join(l("tagPart"), p.tags.map((t) => t.name).join(" · "))}
            </Text>
          ) : null}
          {!!Object.keys(p.translations).length && <Facts values={p.translations} />}
          {p.attachments.map((a) => (
            <External key={a.url} name={join(a.name, a.mime)} url={a.url} />
          ))}
        </>
      ) : null}
    </View>
  );
}

// Draft keystrokes do not change the timeline.
const HistoryParts = memo(function HistoryParts({
  parts,
  source,
  now,
  events,
  collapseBots,
  translate,
  copy,
}: {
  parts: Part[];
  source?: ActivitySource;
  now: number;
  events?: boolean;
  collapseBots?: boolean;
  translate?: (body: string) => void;
  copy?: (p: Part) => void;
}) {
  const rows = useMemo(() => timelineRows(parts, events), [parts, events]);
  return rows.map((row) =>
    row.events ? (
      <Activity key={"activity:" + row.events[0]?.id} events={row.events} now={now} source={source} />
    ) : (
      <HistoryMessage
        key={row.part.id}
        part={row.part}
        now={now}
        collapse={collapseBots}
        translate={translate}
        copy={copy}
      />
    ),
  );
});

const ChatParts = memo(function ChatParts({
  chat,
  names,
  parent,
  replyTo,
}: Pick<OpenCase, "chat"> & Pick<Composer, "parent" | "replyTo"> & { names: ReadonlyMap<string, string> }) {
  const { l, time } = useLabels();
  return chat.map((v) => (
    <Fragment key={v.id}>
      <Notice>{join(names.get(v.actor) || l("operator"), time(v.at), v.text.parent && l("reply"))}</Notice>
      <Body>{v.text.text}</Body>
      <Button
        variant="text"
        label={l(parent === v.id ? "cancel" : "replyInThread")}
        onPress={() => replyTo(parent === v.id ? undefined : v.id)}
      />
    </Fragment>
  ));
});

function EmailFromText({ queue, text, close }: { queue: Props["queue"]; text: string; close: () => void }) {
  const { l } = useLabels();
  const review = useReview(queue.api, "email-copy");
  return (
    <SettingsPage title={l("copyAsEmail")} keyboard toolbar>
      <Stack>
        <NewMessage queue={queue} copiedText={text} cancel={close} review={review} />
        <Review
          control={review}
          finished={(results) => {
            if (results[0]?.state === "done") close();
            void queue.query.refetch();
          }}
        />
      </Stack>
    </SettingsPage>
  );
}

export function Conversation({ queue: q, target, shelf, outdated: changed, close, follow }: Props) {
  const { l, time, label, message, language } = useLabels();
  const now = useNow(60_000);
  const item = useCase(q, target);
  const failed = q.failed || item.history.isError || item.work.isError;
  const outdated = changed || failed;
  const c = useComposer(item, shelf);
  const { account } = q;
  const copy = useMessageCopy(item, outdated);
  const { details: d, history } = item;
  const after = successor(q.rows, target);
  const justReplied =
    q.replied?.externalId === target.externalId &&
    target.version > q.replied.version &&
    d?.state === "open" &&
    !d.waiting;
  const { draft, mode } = c;
  const writing = useWriting(draft, c.write, mode === "note", 16000);
  const { busy, run, error } = useAction();
  const [tab, show] = useState<Tab>("conversation");
  const [suggestion, suggest] = useState("");
  const [asking, setAsking] = useState(false);
  const help = useAssistance(item, c, outdated, language);
  const { open: openForm } = help;
  const translate = useCallback(
    (body: string) => {
      openForm("translate", body);
      setAsking(true);
    },
    [openForm],
  );
  const [selecting, choose] = useState(false);
  const [attachments, files] = useState(false);
  const { colors } = useTheme();
  const review = useReview(q.api, JSON.stringify([target, mode, account.revision, outdated]));
  const people = useTeam(q.orgId).data?.people;
  const names = useMemo(() => new Map(people?.map((p) => [p.id, p.name])), [people]);
  const gate = item.permitted;
  const { height, width } = useWindowDimensions();
  const scale = useFontScale();
  // Keep the entire editor reachable when the keyboard and the dock would cover the conversation.
  const inline = height / scale < 560;
  const stacked = width / scale < 340;
  const audience = (kind: Composer["mode"]) =>
    join(
      kind !== "chat" && !account.canWrite && l("readOnly"),
      l(kind === "reply" ? "replyInfo" : kind === "note" ? "noteInfo" : "chatInfo"),
      kind !== "chat" && account.sender,
    );
  useStepBack(
    () => {
      if (review.writing || c.busy) return;
      if (writing.open) writing.toggle(false);
      else if (asking) setAsking(false);
      else if (selecting) choose(false);
      else if (suggestion) suggest("");
      else if (review.batch || review.busy) review.cancel();
      else if (tab !== "conversation") show("conversation");
      else close();
    },
    undefined,
    !copy.text,
  );
  const favorite = !!item.latest?.own.some((a) => a.kind === "favorite");
  const unresolved = mode !== "chat" && unresolvedFields(draft.text);
  const canSend =
    !unresolved &&
    !!d &&
    !outdated &&
    gate(mode) &&
    c.enabled &&
    !!draft.text.trim() &&
    !draft.conflict &&
    !busy &&
    !review.busy &&
    (mode === "chat" || account.canWrite) &&
    !(mode === "reply" && d.ticket && d.ticket.category !== "Customer");
  const refresh = async (id: string) => refreshCurrentCase(item, await follow(id));
  const get = (id: string) => void run(() => refresh(id));
  const submit = () =>
    void run(async () => {
      if (mode === "chat") return c.sendChat();
      const action = await c.review();
      if (action) await review.prepare([target], action);
    });
  const main = () => {
    if (!d)
      return history.isPending && !item.blocked ? (
        <SkeletonList />
      ) : (
        <Notice>{history.error ? message(history.error) : l("noAccess")}</Notice>
      );
    if (review.batch || review.busy) return null;
    if (selecting)
      return (
        <Stack>
          <Heading word="destination" />
          <GroupedList>
            {modes
              .filter((m) => gate(m))
              .map((m) => (
                <GroupedRow
                  key={m}
                  label={l(m)}
                  labelLines={0}
                  sub={audience(m)}
                  subLines={0}
                  checked={m === mode}
                  onPress={() => {
                    review.cancel();
                    c.switchTo(m);
                    files(false);
                    choose(false);
                  }}
                />
              ))}
          </GroupedList>
          <Button centered wrap label={l("cancel")} variant="text" onPress={() => choose(false)} />
        </Stack>
      );
    if (suggestion) {
      const disabled = outdated || !gate("reply") || !c.enabled || c.reply.conflict;
      const applyDraft = (text: string) => {
        if (disabled) return;
        c.copyToReply(text);
        suggest("");
        show("conversation");
      };
      return (
        <Stack>
          <Heading word="preview" />
          <Body>{suggestion}</Body>
          {c.reply.conflict ? <Notice>{l("conflict")}</Notice> : null}
          <Button
            wide
            wrap
            variant="primary"
            label={l(c.reply.text ? "addToReply" : "aiUse")}
            disabled={disabled}
            onPress={() => applyDraft([c.reply.text, suggestion].filter(Boolean).join("\n"))}
          />
          {c.reply.text ? (
            <Button
              wide
              wrap
              variant="secondary"
              label={l("replaceReply")}
              disabled={disabled}
              onPress={() => applyDraft(suggestion)}
            />
          ) : null}
          <Button wrap variant="text" label={l("cancel")} onPress={() => suggest("")} />
        </Stack>
      );
    }
    const deadline = nextDeadline(d);
    const overdue = !!deadline && deadline.at <= now;
    return (
      <Stack>
        <View style={{ gap: SPACE[1] }}>
          <Text variant="small">
            {join(
              label(d.state),
              d.ticket?.category,
              d.ticket?.number,
              d.ticket?.state,
              d.channel === "chat" ? l("messenger") : d.channel,
              account.admins.find((a) => a.id === d.admin)?.name ?? l("unassigned"),
              d.priority && d.priority !== "none" && label(d.priority),
            )}
          </Text>
          {d.sla || deadline ? (
            <Text variant="caption" tone={overdue ? "danger" : "muted"}>
              {deadline
                ? join(overdue && l("overdue"), l(deadline.label), time(deadline.value))
                : join(l("slaState"), d.sla && slaStatus(l, d.sla))}
            </Text>
          ) : null}
        </View>
        <FilterBar
          items={tabs.map((key) => ({ key, label: l(key) }))}
          value={tab}
          onChange={(key) => {
            const next = tabs.find((v) => v === key);
            if (next) show(next);
          }}
        />
        {tab === "details" ? (
          <Context
            item={item}
            review={!outdated ? review : undefined}
            open={get}
            refreshCase={() => refresh(target.externalId)}
          />
        ) : tab === "actions" ? (
          <Actions item={item} control={review} disabled={outdated} />
        ) : tab === "macros" || tab === "articles" ? (
          <Library key={tab} item={item} source={tab} offer={suggest} />
        ) : (
          <>
            {history.hasNextPage ? (
              <More loading={history.isFetchingNextPage} load={() => history.fetchNextPage()} older />
            ) : null}
            <HistoryParts
              parts={item.parts}
              source={item.activitySource}
              now={now}
              events={q.layout.events}
              collapseBots={q.layout.collapseBots}
              copy={copy.pick}
              translate={help.active ? translate : undefined}
            />
            {item.latest?.own
              .filter((v) => v.kind === "presence" && v.actor !== q.userId)
              .map((v) => (
                <Notice key={v.actor}>
                  {join(l("presence"), names.get(v.actor) || l("operator"), label(v.data.mode ?? "view"))}
                </Notice>
              ))}
            {mode === "chat" && gate("chat") ? (
              <Stack>
                {item.work.hasNextPage ? (
                  <More loading={item.work.isFetchingNextPage} load={() => item.work.fetchNextPage()} older />
                ) : null}
                <ChatParts chat={item.chat} names={names} parent={c.parent} replyTo={c.replyTo} />
                <MentionList item={item} composer={c} />
              </Stack>
            ) : null}
            {gate(mode) ? (
              <>
                {mode !== "chat" && (
                  <Button
                    wrap
                    size="sm"
                    variant="text"
                    icon="file"
                    label={join(l("attach"), draft.attachments.length || null, mode === "reply" && l("quick"))}
                    onPress={() => files(!attachments)}
                  />
                )}
                {mode === "reply" && item.queue.layout.signature ? (
                  <Button
                    wrap
                    variant="text"
                    size="sm"
                    label={l("addSignature")}
                    disabled={!c.enabled}
                    onPress={() => c.edit([draft.text, item.queue.layout.signature].filter(Boolean).join("\n"))}
                  />
                ) : null}
                {attachments && mode !== "chat" && <Files c={c} />}
                {attachments && mode === "reply" && (
                  <Field
                    title={l("quick")}
                    value={draft.options.join("\n")}
                    change={(v) => c.quick(v.split("\n").slice(0, 10))}
                    multi
                  />
                )}
                {draft.conflict ? (
                  <>
                    <Notice>{l("conflict")}</Notice>
                    <Button variant="secondary" label={l("keep")} onPress={() => c.resolve(true)} />
                    <Button label={l("remote")} variant="text" onPress={() => c.resolve(false)} />
                  </>
                ) : draft.dirty || draft.failed ? (
                  <Button label={l(draft.failed ? "retry" : "save")} variant="text" onPress={() => void run(c.save)} />
                ) : draft.text || draft.attachments.length || draft.options.length ? (
                  <Notice>{l("saved")}</Notice>
                ) : null}
              </>
            ) : (
              <Notice>{l("readOnly")}</Notice>
            )}
            {d.kind === "conversation" && gate("triage") && account.canWrite ? (
              <Button
                label={l(d.state === "closed" ? "reopen" : "close")}
                disabled={busy || outdated}
                variant="secondary"
                onPress={() =>
                  void run(() => review.prepare([target], { kind: d.state === "closed" ? "open" : "close" }))
                }
              />
            ) : null}
          </>
        )}
        {item.work.isError ? <Notice>{message(item.work.error)}</Notice> : null}
      </Stack>
    );
  };
  const active = d && !selecting && !review.busy && !review.batch && !suggestion && tab === "conversation";
  const available = modes.find(gate);
  const dock =
    active && available ? (
      <View style={{ gap: SPACE[1] }}>
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            justifyContent: "space-between",
            alignItems: "center",
            columnGap: SPACE[2],
          }}
        >
          <Button
            size="sm"
            variant="text"
            wrap
            label={l("destination")}
            expanded={selecting}
            onPress={() => choose(true)}
          />
          {mode !== "chat" && gate(mode) ? <Formatting w={writing} value={draft} disabled={!c.enabled} /> : null}
          {help.undo ? (
            <Button variant="text" wrap size="sm" label={l("aiUndo")} onPress={help.undo} />
          ) : help.prepared && mode === "reply" ? (
            <Button
              size="sm"
              label={l("draftReady")}
              wrap
              variant="secondary"
              onPress={() => {
                help.preview();
                setAsking(true);
              }}
            />
          ) : null}
        </View>
        {help.undo ? (
          <Text variant="caption" accessibilityLiveRegion="polite">
            {l("aiInEditor")}
          </Text>
        ) : null}
        {gate(mode) && (
          <Locked
            when={!c.enabled}
            style={{
              gap: SPACE[1],
              ...(mode === "reply"
                ? {}
                : {
                    padding: SPACE[2],
                    borderRadius: SPACE[3],
                    backgroundColor: mode === "note" ? colors.warnSoft : colors.bubble,
                  }),
            }}
          >
            <Text variant="caption" tone="muted">
              {audience(mode)}
            </Text>
            {unresolved ? <Notice>{l("unresolvedFields")}</Notice> : null}
            <LabeledInput
              compact
              label={l(mode)}
              value={draft.text}
              onSelectRange={writing.select}
              onChangeText={(value) => {
                c.edit(value);
                if (!draft.text) c.presence(mode);
              }}
              multiline
              maxLength={16000}
            />
          </Locked>
        )}
        <View style={{ flexDirection: stacked ? "column" : "row", alignItems: "stretch", gap: SPACE[2] }}>
          {help.allowed && mode === "reply" && help.canReply ? (
            <View style={stacked ? undefined : { flex: 1 }}>
              <Button wide variant="secondary" size="sm" wrap label={l("aiCompose")} onPress={() => setAsking(true)} />
            </View>
          ) : null}
          <View style={stacked ? undefined : { flex: 1 }}>
            {gate(mode) ? (
              <Button
                size="sm"
                wide
                wrap
                label={l(mode === "chat" ? "sendChat" : mode === "note" ? "reviewNote" : "reviewReply")}
                disabled={!canSend}
                loading={busy || c.busy || item.work.isPending}
                variant="primary"
                onPress={submit}
              />
            ) : (
              <Button
                variant="secondary"
                size="sm"
                wide
                wrap
                label={l(available)}
                onPress={() => c.switchTo(available)}
              />
            )}
          </View>
        </View>
      </View>
    ) : undefined;
  if (copy.text) return <EmailFromText queue={q} text={copy.text} close={copy.close} />;
  return (
    <SettingsPage
      title={d?.title || l("conversation")}
      keyboard
      bottom={inline ? undefined : dock}
      onRefresh={() => Promise.all([q.refresh(), item.history.refetch()]).then(() => {})}
    >
      <Stack>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: SPACE[1] }}>
          <View style={{ flex: 1 }}>
            <Button wrap size="sm" icon="left" label={l("inbox")} variant="text" onPress={close} />
          </View>
          {help.allowed && d && !selecting && !review.busy && !review.batch && !suggestion ? (
            <Button
              wrap
              size="sm"
              variant="secondary"
              label={l("aiHelp")}
              disabled={outdated}
              onPress={() => setAsking(true)}
            />
          ) : null}
          {active ? (
            <View style={{ flex: 1, flexDirection: "row", justifyContent: "flex-end" }}>
              <Button
                wrap
                size="sm"
                icon="star"
                label={l("favorite")}
                hint={l(favorite ? "yes" : "no")}
                variant={favorite ? "secondary" : "text"}
                disabled={busy || !item.latest}
                onPress={() =>
                  void run(async () => {
                    await item.record({ kind: "favorite", active: !favorite });
                    await item.work.refetch();
                    await q.query.refetch();
                  })
                }
              />
            </View>
          ) : null}
        </View>
        {outdated ? <Notice>{l(failed ? "stale" : "newer")}</Notice> : null}
        {outdated || !d ? (
          <Button
            wrap
            variant="secondary"
            disabled={busy}
            label={l("refreshCase")}
            onPress={() => get(target.externalId)}
          />
        ) : null}
        {justReplied && !outdated && gate("triage") && account.canWrite && d?.kind === "conversation" ? (
          <Notice>{join(l("replyRecorded"), l("noDeliveryClaim"))}</Notice>
        ) : null}
        {main()}
        {inline ? dock : null}
        {help.allowed && (
          <Assistant
            help={help}
            open={asking}
            close={() => setAsking(false)}
            refresh={() => {
              setAsking(false);
              get(target.externalId);
            }}
            apply={() => {
              if (help.applyReply()) {
                review.cancel();
                show("conversation");
                setAsking(false);
              }
            }}
          />
        )}
        {d && !outdated ? (
          <Review
            control={review}
            allowNext={!!after}
            finished={(results, reviews, advance) => {
              const result = results[0];
              const action = reviews[0]?.action;
              if (
                result?.state === "done" &&
                action &&
                (action.kind === "reply" || action.kind === "note") &&
                typeof action.body === "string"
              )
                shelf.delivered(target, action.kind, action.body, action.marks);
              if (result?.state === "done") {
                item.afterChange(action?.kind);
                q.setReplied(action?.kind === "reply" ? target : undefined);
                get(advance && after ? after.externalId : target.externalId);
              } else void item.work.refetch();
            }}
          />
        ) : null}
        <Notice>{error}</Notice>
      </Stack>
    </SettingsPage>
  );
}

function Files({ c }: { c: Composer }) {
  const { l } = useLabels();
  const { busy, run, error } = useAction();
  const files = c.draft.attachments;
  const add = async () => {
    const picker = await import("expo-document-picker");
    const { File } = await import("expo-file-system");
    const result = await picker.getDocumentAsync({ multiple: false, copyToCacheDirectory: true });
    const item = result.assets?.[0];
    if (!item) return;
    const picked = new File(item.uri);
    const remaining = 4 * 1024 * 1024 - files.reduce((n, f) => n + Math.ceil(f.data.length * 0.75), 0);
    if (files.length >= 6 || picked.size > remaining) throw new Error(l("filesHint"));
    const data = await picked.base64();
    if (Math.ceil(data.length * 0.75) > remaining) throw new Error(l("filesHint"));
    c.files([...files, { data, name: item.name, type: item.mimeType || "application/octet-stream" }]);
  };
  return (
    <Stack>
      {files.map((f) => (
        <Button
          wrap
          key={f.name + f.data.length}
          label={join(l("remove"), f.name)}
          variant="text"
          disabled={busy}
          onPress={() => c.files(files.filter((v) => v !== f))}
        />
      ))}
      <Button
        wrap
        label={l("attach")}
        loading={busy}
        disabled={files.length >= 6}
        variant="secondary"
        onPress={() => void run(add)}
      />
      <Notice>{error || l("filesHint")}</Notice>
    </Stack>
  );
}

function MentionList({ item, composer: c }: { item: OpenCase; composer: Composer }) {
  const { l } = useLabels();
  const team = useTeam(item.queue.orgId);
  const [value, search] = useState("");
  const list =
    team.data?.people
      .filter(
        (p) =>
          p.id !== item.queue.userId &&
          (c.mentions.includes(p.id) || (!!value.trim() && p.name.toLowerCase().includes(value.trim().toLowerCase()))),
      )
      .slice(0, 20) ?? [];
  return (
    <>
      <Field title={l("mentions")} value={value} change={search} />
      {list.length ? (
        <GroupedList>
          {list.map((p) => (
            <GroupedRow
              key={p.id}
              label={p.name}
              toggle={c.mentions.includes(p.id)}
              onPress={() =>
                c.mention((prev) => (prev.includes(p.id) ? prev.filter((i) => i !== p.id) : [...prev, p.id]))
              }
            />
          ))}
        </GroupedList>
      ) : null}
    </>
  );
}
function Library({
  item,
  source,
  offer,
}: {
  item: OpenCase;
  source: "articles" | "macros";
  offer: (s: string) => void;
}) {
  const { l, message, label } = useLabels();
  const t = useTemplates(item);
  const { busy, run, error } = useAction();
  const [sig, sign] = useState(item.queue.layout.signature ?? "");
  const [signature, customize] = useState(false);
  const { data, state, items, idle, text, edit, submit, disabled, limit } = useLibrary(item, source);
  const hint = l(source === "macros" ? "searchMacros" : "searchArticles");
  const search = () => {
    Keyboard.dismiss();
    submit();
  };
  return (
    <Stack>
      <SearchField
        value={text}
        placeholder={hint}
        accessibilityLabel={hint}
        maxLength={limit}
        onChangeText={edit}
        onSubmitEditing={search}
      />
      <Button
        variant="secondary"
        size="sm"
        label={l("find")}
        disabled={disabled}
        loading={disabled && data.isFetching && !data.isFetchingNextPage}
        onPress={search}
      />
      {source === "macros" ? (
        <>
          <Notice>{l("macroNotice")}</Notice>
          <Button size="sm" variant="text" label={l("signature")} onPress={() => customize(!signature)} />
          {signature ? (
            <>
              <Field title={l("signature")} multi limit={500} value={sig} change={sign} />
              <Button
                variant="secondary"
                label={l("save")}
                loading={busy}
                onPress={() =>
                  void run(async () => {
                    await item.queue.changeLayout({ signature: sig.trim() });
                    customize(false);
                  })
                }
              />
            </>
          ) : null}
          {t.allowed ? (
            <Button wrap size="sm" variant="text" label={l("manageMacros")} onPress={() => t.toggle(!t.open)} />
          ) : null}
          {t.allowed && t.open ? (
            <>
              <Body>{join(t.audienceName, l("templateInfo"))}</Body>
              <Pick
                title={l("localTemplate")}
                value={t.key}
                change={t.pick}
                values={["", ...t.rows.map((v) => v.key)]}
                display={(id) => t.rows.find((v) => v.key === id)?.data.name ?? l("newTemplate")}
              />
              <Field title={l("name")} value={t.name} change={t.rename} limit={180} />
              <Field title={l("message")} value={t.body} change={t.edit} multi limit={12000} />
              <Button
                wide
                wrap
                variant="primary"
                label={l("save")}
                disabled={!t.body.trim() || !t.name.trim()}
                loading={busy}
                onPress={() =>
                  void run(async () => {
                    await t.save(false);
                    await data.refetch();
                  })
                }
              />
              {t.key ? (
                <Button
                  wrap
                  variant="secondary"
                  label={l("remove")}
                  disabled={busy}
                  onPress={() =>
                    void run(async () => {
                      await t.save(true);
                      await data.refetch();
                    })
                  }
                />
              ) : null}
            </>
          ) : null}
          <Notice>{error}</Notice>
        </>
      ) : null}
      {idle ? (
        <Notice>{l("articleHint")}</Notice>
      ) : data.isError ? (
        <Notice>{message(data.error)}</Notice>
      ) : !data.data ? (
        <SkeletonList />
      ) : state && state !== "ready" ? (
        <Notice>{label(state)}</Notice>
      ) : (
        items.map((v) => (
          <View key={v.id} style={{ gap: SPACE[2], paddingVertical: SPACE[2] }}>
            <Body>{join(v.local && l("localTemplate"), v.name)}</Body>
            <Notice>{v.body || v.description}</Notice>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE[2] }}>
              {v.url ? <External url={v.url} name={l("openArticle")} /> : null}
              {v.body || v.url ? (
                <Button
                  wrap
                  variant="secondary"
                  label={l("preview")}
                  onPress={() => offer(v.url ? [v.name, v.url].join(" ") : (v.body ?? ""))}
                />
              ) : null}
            </View>
          </View>
        ))
      )}
      {state === "ready" && !data.isError && !items.length && !data.hasNextPage ? (
        <Notice>{l(source === "macros" ? "noMacros" : "noArticles")}</Notice>
      ) : null}
      {data.hasNextPage ? <More loading={data.isFetchingNextPage} load={() => data.fetchNextPage()} /> : null}
    </Stack>
  );
}
