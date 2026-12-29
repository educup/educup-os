import { useTeam } from "@agenteschat/client";
import { useAssistance } from "@agenteschat/client/lib/support-assistance";
import { type Composer, type DraftShelf, useComposer } from "@agenteschat/client/lib/support-composer";
import {
  type OpenCase,
  type Queue,
  successor,
  unresolvedFields,
  useCase,
  useLibrary,
  useReview,
  useTemplates,
} from "@agenteschat/client/lib/support-desk";
import { isBot, messageKind, sender, timelineRows } from "@agenteschat/client/lib/support-presentation";
import { modes, type Part, type Target } from "@agenteschat/client/lib/support-types";
import { slaStatus } from "@agenteschat/client/lib/support-words";
import { Fragment, memo, useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import { Button, Filters, GroupedList, GroupedRow, IconButton, Locked, SkeletonList, Text, useTheme } from "@/ui";
import { LabeledInput } from "@/ui/LabeledInput";
import { SPACE } from "@/ui/rhythm";
import { SettingsPage } from "../settings/parts";
import { useNow } from "../shared/hooks";
import { Actions } from "./Actions";
import { Assistant } from "./Assistant";
import { Context } from "./Context";
import { Body, External, Facts, Field, Heading, join, Notice, Pick, Stack, useAction, useLabels } from "./common";
import { Review } from "./Review";

type Props = {
  queue: Queue;
  target: Target;
  shelf: DraftShelf;
  outdated: boolean;
  close: () => void;
  follow: (id: string) => Promise<Target>;
};
const tabs = ["conversation", "details", "assistant", "actions", "macros", "articles"] as const;
type Tab = (typeof tabs)[number];

function Activity({ events, now }: { events: Part[]; now: number }) {
  const { l, label, shortTime } = useLabels();
  const [expanded, expand] = useState(false);
  const first = events[0];
  if (!first) return null;
  return (
    <View style={{ gap: SPACE[1] }}>
      {events.length > 1 ? (
        <Button
          variant="text"
          label={join(
            l("providerActivity"),
            events.length,
            shortTime(first.at, now),
            l(expanded ? "collapse" : "expand"),
          )}
          onPress={() => expand(!expanded)}
        />
      ) : null}
      {expanded || events.length === 1
        ? events.map((p) => (
            <Text key={p.id} variant="caption" tone="muted">
              {join(p.author, label(p.type), shortTime(p.at, now))}
            </Text>
          ))
        : null}
    </View>
  );
}

function HistoryMessage({
  part: p,
  now,
  collapse,
  translate,
}: {
  part: Part;
  now: number;
  collapse?: boolean;
  translate?: (body: string) => void;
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
  now,
  events,
  collapseBots,
  translate,
}: {
  parts: Part[];
  now: number;
  events?: boolean;
  collapseBots?: boolean;
  translate?: (body: string) => void;
}) {
  const rows = useMemo(() => timelineRows(parts, events), [parts, events]);
  return rows.map((row) =>
    row.events ? (
      <Activity key={"activity:" + row.events[0]?.id} events={row.events} now={now} />
    ) : (
      <HistoryMessage key={row.part.id} part={row.part} now={now} collapse={collapseBots} translate={translate} />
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

export function Conversation({ queue: q, target, shelf, outdated: changed, close, follow }: Props) {
  const { l, time, label, message, language } = useLabels();
  const now = useNow(60_000);
  const item = useCase(q, target);
  const failed = q.failed || item.history.isError || item.work.isError;
  const outdated = changed || failed;
  const c = useComposer(item, shelf);
  const { account } = q;
  const { details: d, history } = item;
  const after = successor(q.rows, target);
  const justReplied =
    q.replied?.externalId === target.externalId &&
    target.version > q.replied.version &&
    d?.state === "open" &&
    !d.waiting;
  const { draft, mode } = c;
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
  const availableTabs = tabs.filter((v) => v !== "assistant" || help.allowed);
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
  const get = (id: string) =>
    void run(async () => {
      const next = await follow(id);
      // A new case or version has its own queries. Don't ask for the old one after switching.
      if (next.externalId === target.externalId && next.version === target.version)
        await Promise.all([history.refetch(), item.work.refetch()]);
    });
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
          {modes
            .filter((m) => gate(m))
            .map((m) => (
              <Button
                key={m}
                label={l(m)}
                variant={m === mode ? "secondary" : "text"}
                onPress={() => {
                  review.cancel();
                  c.switchTo(m);
                  files(false);
                  choose(false);
                }}
              />
            ))}
          <Button label={l("cancel")} variant="text" onPress={() => choose(false)} />
        </Stack>
      );
    if (suggestion)
      return (
        <Stack>
          <Heading word="preview" />
          <Body>{suggestion}</Body>
          <Button
            variant="primary"
            label={l("replaceReply")}
            disabled={outdated || !gate("reply")}
            onPress={() => {
              c.copyToReply(suggestion);
              suggest("");
              show("conversation");
            }}
          />
          <Button variant="text" label={l("cancel")} onPress={() => suggest("")} />
        </Stack>
      );
    const overdue = !!d.slaDueAt && Date.parse(d.slaDueAt) < now;
    return (
      <Stack>
        <View style={{ gap: SPACE[1] }}>
          <Text variant="small">
            {join(
              label(d.state),
              d.ticket?.category,
              d.ticket?.number,
              d.ticket?.state,
              d.channel,
              account.admins.find((a) => a.id === d.admin)?.name ?? l("unassigned"),
              d.priority && d.priority !== "none" && label(d.priority),
            )}
          </Text>
          {d.sla || d.slaDueAt ? (
            <Text variant="caption" tone={overdue ? "danger" : "muted"}>
              {d.slaDueAt
                ? join(l(overdue ? "overdue" : "sla"), time(d.slaDueAt))
                : join(l("slaState"), d.sla && slaStatus(l, d.sla))}
            </Text>
          ) : null}
        </View>
        <Filters
          items={availableTabs.map((key) => ({ key, label: l(key === "assistant" ? "aiHelp" : key) }))}
          value={tab}
          onChange={(key) => {
            const next = availableTabs.find((v) => v === key);
            if (next === "assistant") setAsking(true);
            else if (next) show(next);
          }}
        />
        {tab === "details" ? (
          <Context item={item} open={get} />
        ) : tab === "actions" ? (
          <Actions item={item} control={review} disabled={outdated} />
        ) : tab === "macros" || tab === "articles" ? (
          <Library key={tab} item={item} source={tab} offer={suggest} />
        ) : (
          <>
            {history.hasNextPage ? (
              <Button
                label={l("older")}
                variant="text"
                disabled={history.isFetchingNextPage}
                onPress={() => void history.fetchNextPage()}
              />
            ) : null}
            <HistoryParts
              parts={item.parts}
              now={now}
              events={q.layout.events}
              collapseBots={q.layout.collapseBots}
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
                  <Button variant="text" label={l("older")} onPress={() => void item.work.fetchNextPage()} />
                ) : null}
                <ChatParts chat={item.chat} names={names} parent={c.parent} replyTo={c.replyTo} />
                <MentionList item={item} composer={c} />
              </Stack>
            ) : null}
            {gate(mode) ? (
              <>
                {mode !== "chat" && (
                  <Button
                    size="sm"
                    variant="text"
                    icon="file"
                    label={join(l("attach"), draft.attachments.length || null, mode === "reply" && l("quick"))}
                    onPress={() => files(!attachments)}
                  />
                )}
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
      <View style={{ gap: 4 }}>
        {help.undo ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[1] }}>
            <Text style={{ flex: 1 }} variant="caption" accessibilityLiveRegion="polite">
              {l("aiInEditor")}
            </Text>
            <Button variant="text" icon="undo" size="sm" label={l("aiUndo")} onPress={help.undo} />
          </View>
        ) : help.prepared && mode === "reply" ? (
          <Button
            size="sm"
            icon="sparkle"
            label={l("draftReady")}
            wrap
            variant="text"
            onPress={() => {
              help.preview();
              setAsking(true);
            }}
          />
        ) : null}
        {gate(mode) && (
          <Locked
            when={!c.enabled}
            style={{
              padding: 4,
              borderRadius: 12,
              backgroundColor: mode === "note" ? colors.warnSoft : mode === "chat" ? colors.bubble : colors.raised,
            }}
          >
            <Text variant="caption" tone="muted">
              {join(
                mode !== "chat" && !account.canWrite && l("readOnly"),
                l(mode === "reply" ? "replyInfo" : mode === "note" ? "noteInfo" : "chatInfo"),
                mode !== "chat" && account.sender,
              )}
            </Text>
            {mode === "reply" && item.queue.layout.signature ? (
              <Button
                variant="text"
                size="sm"
                label={l("addSignature")}
                onPress={() => c.edit([draft.text, item.queue.layout.signature].filter(Boolean).join("\n"))}
              />
            ) : null}
            {unresolved ? <Notice>{l("unresolvedFields")}</Notice> : null}
            <LabeledInput
              compact
              label={l(mode)}
              value={draft.text}
              onChangeText={(value) => {
                c.edit(value);
                if (!draft.text) c.presence(mode);
              }}
              multiline
              maxLength={16000}
            />
          </Locked>
        )}
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[4] }}>
          <View style={{ flex: 1 }}>
            <Button size="sm" variant="text" wrap label={l("destination")} onPress={() => choose(true)} />
          </View>
          {help.allowed && mode === "reply" && help.canReply ? (
            <View style={{ maxWidth: "40%" }}>
              <Button
                variant="text"
                size="sm"
                icon="sparkle"
                wrap
                label={l("aiCompose")}
                onPress={() => setAsking(true)}
              />
            </View>
          ) : null}
          <View style={{ flex: 2 }}>
            {gate(mode) ? (
              <Button
                size="sm"
                wide
                wrap
                label={mode === "chat" ? l("sendChat") : join(l("review"), l(mode))}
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
  return (
    <SettingsPage
      title={d?.title || l("conversation")}
      keyboard
      bottom={dock}
      onRefresh={() => Promise.all([q.refresh(), item.history.refetch()]).then(() => {})}
    >
      <Stack>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: SPACE[1] }}>
          <View style={{ flex: 1 }}>
            <Button size="sm" icon="left" label={l("inbox")} variant="text" onPress={close} />
          </View>
          {active ? (
            <View style={{ flex: 1, flexDirection: "row", justifyContent: "flex-end" }}>
              <Button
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
          <Button variant="secondary" disabled={busy} label={l("refreshCase")} onPress={() => get(target.externalId)} />
        ) : null}
        {justReplied && !outdated && gate("triage") && account.canWrite && d?.kind === "conversation" ? (
          <Notice>{join(l("replyRecorded"), l("noDeliveryClaim"))}</Notice>
        ) : null}
        {main()}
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
                shelf.delivered(target, action.kind, action.body);
              if (result?.state === "done") {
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
          key={f.name + f.data.length}
          label={join(l("remove"), f.name)}
          variant="text"
          disabled={busy}
          onPress={() => c.files(files.filter((v) => v !== f))}
        />
      ))}
      <Button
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
  const [text, type] = useState(""),
    [query, search] = useState("");
  const t = useTemplates(item);
  const { busy, run, error } = useAction();
  const [sig, sign] = useState(item.queue.layout.signature ?? "");
  const [signature, customize] = useState(false);
  const { data, state, items } = useLibrary(item, source, query);
  return (
    <Stack>
      <Field title={l("search")} value={text} change={type} />
      <Button variant="secondary" label={l("search")} onPress={() => search(text)} />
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
            <Button size="sm" variant="text" label={l("manageMacros")} onPress={() => t.toggle(!t.open)} />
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
      {data.isError ? (
        <Notice>{message(data.error)}</Notice>
      ) : !data.data ? (
        <SkeletonList />
      ) : state && state !== "ready" ? (
        <Notice>{label(state)}</Notice>
      ) : (
        items.map((v) => (
          <Fragment key={v.id}>
            <Body>{join(v.local && l("localTemplate"), v.name)}</Body>
            <Notice>{v.body || v.description}</Notice>
            {v.url ? <External url={v.url} /> : null}
            {v.body || v.url ? (
              <Button variant="secondary" label={l("preview")} onPress={() => offer(v.body || v.url || "")} />
            ) : null}
          </Fragment>
        ))
      )}
      {state === "ready" && !items.length ? <Notice>{l("noResults")}</Notice> : null}
      {data.hasNextPage ? (
        <Button
          variant="secondary"
          label={l("more")}
          loading={data.isFetchingNextPage}
          onPress={() => void data.fetchNextPage()}
        />
      ) : null}
    </Stack>
  );
}
