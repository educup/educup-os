import { type Destination, destinations, escalation, refs } from "@agenteschat/client/lib/support-actions";
import { usePanelAdvice } from "@agenteschat/client/lib/support-assistance";
import { type OpenCase, type ReviewControl, useCaseRead } from "@agenteschat/client/lib/support-desk";
import {
  type Decisions,
  type PanelLookups,
  panelFailure,
  refreshCaseFor,
  useDecisions,
  useFrame,
  usePanelFields,
} from "@agenteschat/client/lib/support-panels";
import { panelTitle, relatedGroups, relatedInfo } from "@agenteschat/client/lib/support-presentation";
import type {
  Contact,
  Details,
  Escalation,
  Frame,
  Links,
  Placement,
  Receipt,
} from "@agenteschat/client/lib/support-types";
import { slaStatus } from "@agenteschat/client/lib/support-words";
import { hasRight } from "@agenteschat/ui/support-access";
import { Fragment, useState } from "react";
import { Button, GroupedList, GroupedRow, SearchField, SkeletonList } from "@/ui";
import {
  Body,
  Check,
  External,
  Facts,
  Field,
  Heading,
  join,
  Named,
  Notice,
  Pick,
  Stack,
  useAction,
  useLabels,
} from "./common";
import { HistoryTools } from "./HistoryTools";
import { ProfileActivity } from "./ProfileActivity";
import { Ownership } from "./Service";

export function Context({
  item,
  open,
  refreshCase,
  review,
}: PanelProps & { open: (id: string) => void; review?: ReviewControl }) {
  const { l, time } = useLabels();
  const data = item.details;
  if (!data) return null;
  const { account } = item.queue;
  const grants = account.policy?.grants ?? [];
  return (
    <Stack>
      {account.service && data.kind === "conversation" && <Ownership item={item} open={open} />}
      {grants.includes("panels") && account.panels.length > 0 ? <Panels item={item} refreshCase={refreshCase} /> : null}
      <Heading word="conversationAttributes" />
      <Properties
        values={{
          assignee: account.admins.find((a) => a.id === data.admin)?.name ?? l("unassigned"),
          teamInbox: account.teams.find((t) => "team:" + t.id === data.team)?.name,
          slaPolicy: data.slaName,
          slaState: data.sla && slaStatus(l, data.sla),
          sla: data.slaDueAt && time(data.slaDueAt),
          channel: data.channel === "chat" ? l("messenger") : data.channel,
          emailHeaders: data.recipients?.map((h) => h.type.toUpperCase() + " " + h.email).join(", ") || undefined,
          originChannel: data.originChannel !== data.channel ? data.originChannel : undefined,
          rating: data.rating,
          tagThread: data.tags.map((t) => t.name).join(" · "),
        }}
      />
      <Properties values={data.attributes} />
      {grants.includes("contacts")
        ? data.contacts.map((id) => <Customer key={id} item={item} id={id} review={review} />)
        : null}
      {relatedGroups(data.related)
        .filter((group) => group.cases.length)
        .map((group) => (
          <Fragment key={group.heading}>
            <Heading word={group.heading} />
            <RelatedList cases={group.cases} open={open} />
          </Fragment>
        ))}
      <References item={item} canShare={hasRight(account.policy, "escalateCase") && grants.includes("share")} />
      <HistoryTools item={item} />
      <External url={data.url} />
      <History item={item} />
    </Stack>
  );
}
function RelatedList({ cases, open }: { cases: Details["related"]; open: (id: string) => void }) {
  const { l, shortTime } = useLabels();
  const [count, show] = useState(4);
  return (
    <>
      <GroupedList>
        {cases.slice(0, count).map((r) => {
          const info = relatedInfo(l, r);
          return (
            <GroupedRow
              key={r.externalId}
              label={info.title}
              labelLines={0}
              sub={join(info.subtitle, r.updatedAt && shortTime(r.updatedAt))}
              subLines={0}
              chevron
              onPress={() => open(r.externalId)}
            />
          );
        })}
      </GroupedList>
      {cases.length > count ? (
        <Button
          centered
          wrap
          variant="secondary"
          label={join(l("showMoreCases"), cases.length - count)}
          onPress={() => show(count + 8)}
        />
      ) : null}
    </>
  );
}

function Properties({ values }: { values: Record<string, unknown> }) {
  const { l, label } = useLabels();
  const fields = Object.entries(values).filter(([, v]) => v != null && v !== "" && typeof v !== "object");
  if (!fields.length) return null;
  return (
    <GroupedList>
      {fields.map(([key, v]) => (
        <GroupedRow
          key={key}
          label={label(key)}
          labelLines={0}
          sub={typeof v === "boolean" ? l(v ? "yes" : "no") : String(v)}
          subLines={0}
        />
      ))}
    </GroupedList>
  );
}
function Customer({ item, id, review }: { item: OpenCase; id: string; review?: ReviewControl }) {
  const { label, message } = useLabels();
  const { data, error } = useCaseRead<Contact>(item, "contact", { contact: id, summary: 1 });
  if (error) return <Notice>{message(error)}</Notice>;
  if (!data) return <SkeletonList />;
  const person = data.card.state === "ready" ? data.card.value : null;
  return (
    <Stack>
      <Heading word="contact" />
      {person ? (
        <>
          <Properties
            values={{
              name: person.name,
              email: person.email,
              phone: person.phone,
              externalId: person.external,
              intercomContact: person.externalId,
              tagContact: person.tags.map((t) => t.name).join(" · "),
              companies:
                data.companies?.state === "ready" ? data.companies.value.map((v) => v.name).join(" · ") : undefined,
              segments:
                data.segments?.state === "ready" ? data.segments.value.map((v) => v.name).join(" · ") : undefined,
            }}
          />
          {person.location && <Properties values={person.location} />}
          {person.attributes && <Properties values={person.attributes} />}
        </>
      ) : (
        <Notice>{label(data.card.state)}</Notice>
      )}
      {person ? <ProfileActivity item={item} data={data} id={id} review={review} /> : null}
    </Stack>
  );
}
function History({ item }: { item: OpenCase }) {
  const { l, label, time, message } = useLabels();
  const [selected, choose] = useState<Receipt>();
  const { busy, error, run } = useAction();
  const audit = useCaseRead<Receipt[]>(item, "history");
  const reconcile = (confirmed: boolean) =>
    void run(async () => {
      if (!selected) return;
      await item.api.post("reconcile", { id: selected.id, confirmed }, item.query);
      choose(undefined);
      await audit.refetch();
    });
  if (audit.isError) return <Notice>{message(audit.error)}</Notice>;
  return (
    <Stack>
      <Heading word="history" />
      {audit.data?.map((r) => (
        <Fragment key={r.id}>
          <Body>{join(label(r.action), label(r.state), r.senderId, time(r.updatedAt), r.providerId || r.reason)}</Body>
          {r.state === "uncertain" && r.actor === item.queue.userId ? (
            <Button wrap label={l("verify")} variant="secondary" onPress={() => choose(r)} />
          ) : null}
        </Fragment>
      ))}
      {selected ? (
        <>
          <External url={item.details?.url ?? ""} />
          <Body>{join(selected.id, label(selected.action), time(selected.updatedAt))}</Body>
          <Button wrap variant="secondary" label={l("observed")} disabled={busy} onPress={() => reconcile(true)} />
          <Button wrap variant="secondary" label={l("absent")} disabled={busy} onPress={() => reconcile(false)} />
          <Button wrap label={l("cancel")} variant="text" onPress={() => choose(undefined)} />
        </>
      ) : null}
      <Notice>{error}</Notice>
    </Stack>
  );
}
function References({ item, canShare }: { item: OpenCase; canShare: boolean }) {
  const { l, label, message } = useLabels();
  const { run, busy, error } = useAction();
  const [kind, choose] = useState<Destination>("task");
  const [type, ref] = useState<string>("task"),
    [id, identify] = useState("");
  const [channel, place] = useState(""),
    [title, name] = useState(""),
    [body, describe] = useState(""),
    [thread, reply] = useState("");
  const [plan, review] = useState<Escalation>();
  const [adding, toggle] = useState(false);
  const links = useCaseRead<Links>(item, "links");
  if (links.isError) return <Notice>{message(links.error)}</Notice>;
  const channels = links.data?.destinations.filter((c) => (kind === "forum") === (c.layout === "forum")) ?? [];
  const allowed =
    kind === "associate"
      ? id.trim()
      : body.trim() && (kind === "channel" || title.trim()) && (kind === "task" || channel);
  const commit = () =>
    void run(async () => {
      if (!plan) {
        const intent = escalation(kind, type, id, channel, title, body, thread);
        review(await item.api.post<Escalation>("links/review", intent, item.query));
        return;
      }
      await item.api.post("links/apply", { token: plan.token, intent: plan.intent }, item.query);
      review(undefined);
      toggle(false);
      describe("");
      name("");
      identify("");
      reply("");
      await links.refetch();
    });
  return (
    <Stack>
      <Heading word="links" />
      {links.data?.links.map((v) => (
        <Fragment key={v.type + v.id}>
          <Body>{join(label(v.type), v.name, v.number)}</Body>
          {v.url ? <External url={v.url} name={l("resource")} /> : null}
        </Fragment>
      ))}
      {canShare && links.data ? (
        <Button
          label={l(adding ? "cancel" : "escalate")}
          variant="secondary"
          onPress={() => {
            review(undefined);
            toggle(!adding);
          }}
        />
      ) : null}
      {canShare && adding ? (
        <>
          <Notice>{l("linkNote")}</Notice>
          {plan ? (
            <>
              <Body>{join(plan.target.name, plan.target.visibility, plan.target.type, plan.target.id)}</Body>
              {plan.target.audience ? (
                <>
                  <Facts values={plan.target.audience} />
                  <Notice>{l("externalAudience")}</Notice>
                </>
              ) : null}
              <Facts values={plan.intent} />
            </>
          ) : (
            <>
              <Pick
                title={l("destination")}
                value={kind}
                values={destinations}
                change={(v) => {
                  choose(v);
                  place("");
                }}
              />
              {kind === "associate" ? (
                <>
                  <Pick title={l("reference")} value={type} values={refs} change={ref} />
                  <Field title={l("externalId")} value={id} change={identify} />
                </>
              ) : (
                <>
                  {kind !== "task" ? (
                    <Named title={l("channel")} items={channels} value={channel} none={l("select")} change={place} />
                  ) : null}
                  {kind === "channel" ? (
                    <Field title={l("thread")} value={thread} change={reply} />
                  ) : (
                    <Field title={l("subject")} value={title} change={name} />
                  )}
                  <Field title={l("message")} value={body} change={describe} multi limit={8000} />
                </>
              )}
            </>
          )}
          <Button
            variant="secondary"
            label={l(plan ? "confirm" : "review")}
            disabled={busy || !allowed}
            onPress={commit}
          />
          <Notice>{error}</Notice>
        </>
      ) : null}
    </Stack>
  );
}
type PanelProps = { item: OpenCase; refreshCase: () => Promise<boolean> };
function Panels({ item, refreshCase }: PanelProps) {
  const { l, label, time } = useLabels();
  const control = useDecisions(item, refreshCase);
  const { placements, pending, current, state } = control;
  const { busy, error, run } = useAction();
  if (placements.isPending) return <SkeletonList />;
  const problem = panelFailure(placements.error ?? pending.error);
  if (placements.isError || (pending.isError && refreshCaseFor(panelFailure(pending.error))))
    return (
      <Stack>
        <Heading word="panels" />
        <Notice>{error || l(problem)}</Notice>
        <Button
          label={l(refreshCaseFor(problem) ? "refreshCase" : "retry")}
          loading={busy}
          variant="secondary"
          onPress={() => void run(() => control.reload(problem))}
        />
      </Stack>
    );
  return (
    <Stack>
      {placements.data.map((p) => (
        <Panel key={p.id + ":" + p.revision} item={item} placement={p} control={control} />
      ))}
      {!placements.data.length ? <Notice>{l("panelMissing")}</Notice> : null}
      {pending.isError ? (
        <>
          <Notice>{l("panelPendingFailed")}</Notice>
          <Button wrap label={l("retry")} variant="text" onPress={() => void pending.refetch()} />
        </>
      ) : pending.data?.length ? (
        <Heading word="pending" />
      ) : null}
      {!pending.isError &&
        pending.data?.map((r) => (
          <Button
            wrap
            key={r.id}
            disabled={busy}
            variant="secondary"
            label={join(
              panelTitle(l, r.name),
              panelTitle(l, r.label ?? label(r.tool)),
              label(r.state),
              time(r.expiresAt),
            )}
            onPress={() => void run(() => control.open(r))}
          />
        ))}
      {current ? (
        <>
          <Heading word="reviewPanel" />
          <Body>
            {join(
              panelTitle(l, current.name),
              current.value.destination,
              panelTitle(l, current.value.label || label(current.value.tool)),
              current.value.operatorId ?? item.queue.userId,
              current.value.assistantId && l("aiRecommended"),
              new Date(current.value.expiresAt).toLocaleString(),
            )}
          </Body>
          <Facts values={current.value.arguments} />
          <Notice>{l("reviewerHint")}</Notice>
          {current.choices.map((step) => (
            <Button
              variant="secondary"
              key={step}
              disabled={busy}
              label={l(step)}
              onPress={() => void run(() => control.submit(step))}
            />
          ))}
          <Button wrap variant="text" label={l("dismiss")} onPress={control.pause} />
        </>
      ) : null}
      <Notice>{error || label(state)}</Notice>
    </Stack>
  );
}
function PanelData({ result }: { result: Frame["result"] }) {
  const { l, time } = useLabels();
  const { fields, text, update, search, empty } = usePanelFields(result, l, time);
  if (empty) return <Notice>{l("panelEmpty")}</Notice>;
  return (
    <>
      {result.content ? <Body>{result.content}</Body> : null}
      {search ? (
        <SearchField
          placeholder={l("panelFind")}
          accessibilityLabel={l("panelFind")}
          value={text}
          onChangeText={update}
          maxLength={140}
        />
      ) : null}
      {search && !fields.length ? <Notice>{l("panelNotFound")}</Notice> : null}
      {fields.length ? (
        <GroupedList>
          {fields.map(({ key, label, value }) => (
            <GroupedRow key={key} label={label} labelLines={0} sub={value} subLines={0} />
          ))}
        </GroupedList>
      ) : null}
    </>
  );
}
function OtherData({ extra: x }: { extra: PanelLookups }) {
  const { l, label } = useLabels();
  if (!x.tools.length) return null;
  return (
    <Stack>
      <Heading word="panelLookups" />
      {x.tools.map((t) => (
        <Button
          wrap
          size="sm"
          key={t.name}
          variant={x.current === t ? "primary" : "secondary"}
          label={panelTitle(l, t.label || label(t.name))}
          onPress={() => x.lookup(x.current === t ? undefined : t.name)}
        />
      ))}
      {x.current ? (
        <>
          {x.issue ? (
            <>
              <Notice>{l(x.issue)}</Notice>
              <Button wrap size="sm" variant="secondary" label={l("retry")} onPress={() => x.lookup(x.current?.name)} />
            </>
          ) : x.result ? (
            <PanelData result={x.result} />
          ) : (
            <SkeletonList rows={2} />
          )}
          <Button wrap centered variant="text" label={l("panelDismiss")} onPress={() => x.lookup()} />
        </>
      ) : null}
    </Stack>
  );
}
function Panel({ item, placement: p, control }: { item: OpenCase; placement: Placement; control: Decisions }) {
  const { l, language, label } = useLabels();
  const { open, toggle, frame, renew, issue, slow, extra } = useFrame(item, p);
  const host = useAction();
  const advice = usePanelAdvice(item, p.id, language);
  const loading = open && !frame && !issue;
  const actions = p.tools.filter((t) => t.mode === "review");
  const reset = () => {
    advice.reset();
    host.clear();
  };
  const refresh = () => {
    reset();
    renew();
    void control.pending.refetch();
  };
  // Native fallback is entirely text and trusted controls. Never hand the provider's HTML to a web view.
  return (
    <Stack>
      <GroupedList>
        <GroupedRow
          label={panelTitle(l, p.name)}
          labelLines={0}
          sub={l(open ? "collapse" : "expand")}
          action={
            open && !issue ? { label: l("refresh"), onPress: refresh, disabled: loading || host.busy } : undefined
          }
          onPress={() => {
            reset();
            toggle();
          }}
        />
      </GroupedList>
      {open ? (
        <>
          {issue ? (
            <>
              <Notice>{l(issue)}</Notice>
              <Button
                variant="secondary"
                label={l(refreshCaseFor(issue) ? "refreshCase" : "retry")}
                disabled={host.busy || item.history.isFetching}
                loading={host.busy}
                onPress={() => {
                  if (!refreshCaseFor(issue)) return refresh();
                  void host.run(async () => {
                    if (await control.reload(issue)) {
                      reset();
                      renew();
                    }
                  });
                }}
              />
            </>
          ) : frame ? (
            <>
              <PanelData result={frame.result} />
              <OtherData extra={extra} />
              {actions.length ? <Notice>{l("approvalRequired")}</Notice> : null}
              {actions.map((t) => {
                const name = panelTitle(l, t.label || label(t.name));
                return (
                  <Fragment key={t.name}>
                    <Button
                      variant="secondary"
                      wrap
                      disabled={host.busy || advice.busy}
                      label={name}
                      onPress={() => void host.run(() => control.review(p, t.name))}
                    />
                    {!t.appOnly && advice.enabled && advice.tool !== t.name ? (
                      <Button
                        icon="sparkle"
                        variant="text"
                        wrap
                        label={join(l("aiReviewAction"), name)}
                        disabled={host.busy}
                        onPress={() => advice.reset(t.name)}
                      />
                    ) : null}
                    {advice.enabled && advice.tool === t.name ? (
                      <>
                        <Notice>{l("aiNoAction")}</Notice>
                        {advice.busy ? (
                          <Notice>{l("aiThinking")}</Notice>
                        ) : advice.answer && !advice.failed ? (
                          <>
                            <Notice>{join(l("aiPrivateResult"), advice.answer.name)}</Notice>
                            <Body>{advice.answer.text}</Body>
                            {advice.answer.clipped ? <Notice>{l("clipped")}</Notice> : null}
                            {advice.answer.proposal ? (
                              <Button
                                variant="secondary"
                                wrap
                                disabled={host.busy}
                                label={join(l("aiReviewRequest"), name)}
                                onPress={() => void host.run(() => control.review(p, t.name, advice.answer?.proposal))}
                              />
                            ) : null}
                          </>
                        ) : (
                          <>
                            <Field title={l("aiExtra")} value={advice.text} change={advice.write} multi limit={1000} />
                            <Check
                              title={l("aiContext")}
                              hint={l(advice.include ? "panelContext" : "panelQuestionOnly")}
                              value={advice.include}
                              change={advice.share}
                            />
                            {advice.failed ? <Notice>{l("aiFailed")}</Notice> : null}
                            <Button
                              wide
                              wrap
                              label={l(advice.failed ? "retry" : "aiAsk")}
                              variant="primary"
                              icon="sparkle"
                              disabled={host.busy || !advice.ready}
                              onPress={() => void advice.ask()}
                            />
                          </>
                        )}
                        <Button
                          variant="text"
                          label={l(advice.answer ? "dismiss" : "cancel")}
                          onPress={() => advice.reset()}
                        />
                      </>
                    ) : null}
                  </Fragment>
                );
              })}
            </>
          ) : (
            <>
              <Body>{l(slow ? "panelSlow" : "loading")}</Body>
              <SkeletonList />
            </>
          )}
          <Notice>{host.error}</Notice>
        </>
      ) : null}
    </Stack>
  );
}
