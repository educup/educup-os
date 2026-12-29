import { type OpenCase, type ReviewControl, useCaseRead } from "@agenteschat/client/lib/support-desk";
import { useSupportAnswer } from "@agenteschat/client/lib/support-panels";
import { relatedGroups, relatedInfo } from "@agenteschat/client/lib/support-presentation";
import {
  type Contact,
  type Details,
  type Links,
  type Receipt,
  type Reference,
  type Target,
  type Task,
  tasks,
} from "@agenteschat/client/lib/support-types";
import { slaStatus } from "@agenteschat/client/lib/support-words";
import { Avatar, Button, Disclosure, Icon, Select } from "@agenteschat/ui";
import { hasRight } from "@agenteschat/ui/support-access";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  Alert,
  Bar,
  Check,
  Choice,
  External,
  Line,
  Modal,
  named,
  OrderRow,
  options,
  Stack,
  useAction,
  useLabels,
  Values,
} from "./common";
import { HistoryTools } from "./HistoryTools";
import { Panels } from "./Panels";
import { Ownership } from "./Service";

/** CSS can hide this column even with the inspector enabled. Defer private
 * lookups until the pane is visible, then preserve edits across resizes. */
export function Inspector({ children }: { children: ReactNode }) {
  const { l } = useLabels();
  const element = useRef<HTMLElement>(null);
  const [opened, reveal] = useState(false);
  useEffect(() => {
    const pane = element.current;
    if (!pane || opened) return;
    if (typeof ResizeObserver === "undefined" || getComputedStyle(pane).display !== "none") {
      reveal(true);
      return;
    }
    const observer = new ResizeObserver((entries) => {
      if (entries.some(({ contentRect }) => contentRect.width > 0)) reveal(true);
    });
    observer.observe(pane);
    return () => observer.disconnect();
  }, [opened]);
  return (
    <aside ref={element} className="sd-side" aria-label={l("details")}>
      {opened && children}
    </aside>
  );
}

const parts = ["contact", "details", "related", "links", "panels", "history"] as const;
type Section = (typeof parts)[number];
type Props = {
  item: OpenCase;
  details: Details;
  triage?: ReviewControl;
  open: (v: Target) => void;
  task?: Task;
  changeTask: (t: Task) => void;
  translated: string;
  compose: (v: string) => void;
  draft: string;
  escalate: () => void;
  articles: () => void;
};

/** Only selecting a different destination opens the existing review. Until
 * confirmation the two fields keep showing the provider's actual values. */
function Assignment({ item, details: d, triage }: Pick<Props, "item" | "details" | "triage">) {
  const { l } = useLabels();
  const { account } = item.queue;
  const { run, busy, error } = useAction();
  const field = (type: "admin" | "team") => {
    const person = type === "admin";
    const choices = named(person ? account.admins : account.teams);
    const current = person ? d.admin : d.team.startsWith("team:") ? d.team.slice(5) : null;
    const label =
      current && current !== "0" ? (choices.find((o) => o.value === current)?.label ?? l("unknown")) : l("unassigned");
    if (person) choices.unshift({ value: "0", label: l("unassigned") });
    return (
      <div className="sd-assignment-line">
        <span>{l(person ? "assignee" : "teamInbox")}</span>
        {triage && choices.length ? (
          <Select
            size="sm"
            aria-label={l(person ? "changeAssignee" : "changeTeam")}
            disabled={busy || triage.busy}
            options={choices}
            placeholder={label}
            value={current || (person ? "0" : "")}
            onValueChange={(id) => {
              if (id && id !== current) void run(() => triage.prepare([item.query], { kind: "assign", type, id }));
            }}
          />
        ) : (
          <strong>{label}</strong>
        )}
      </div>
    );
  };
  return (
    <div className="sd-assignment">
      {field("admin")}
      {field("team")}
      <Alert value={error} />
    </div>
  );
}

export function CaseDetails(props: Props) {
  const { item, details: d, task, open, escalate, articles } = props;
  const { l, show, time } = useLabels();
  const { queue: q } = item;
  const { layout, account } = q;
  const { error, run, busy } = useAction();
  const [edit, configure] = useState(false);
  const order = Array.from(
    new Set([...layout.sections.filter((k): k is Section => parts.includes(k as Section)), ...parts]),
  );
  const enabled = (key: Section) =>
    key === "panels"
      ? account.policy?.grants.includes("panels") && account.panels.length > 0
      : key !== "contact" || account.policy?.grants.includes("contacts");
  const available = order.filter(enabled);
  const label = (key: Section) => l(key === "details" ? "conversationAttributes" : key);
  const move = (index: number, by: number) => {
    const row = available[index],
      neighbour = available[index + by];
    if (!row || !neighbour) return;
    const sections = order.map((key) => (key === row ? neighbour : key === neighbour ? row : key));
    void run(() => q.changeLayout({ sections, sectionsEdited: true }));
  };
  if (task) return <Assistant key={task + ":" + props.translated} {...props} task={task} />;
  return (
    <div className="sd-inspector">
      {d.kind === "conversation" && account.service && <Ownership item={item} open={open} />}
      {d.kind === "conversation" && <Assignment item={item} details={d} triage={props.triage} />}
      <div className="sd-panel-links">
        <Button
          size="sm"
          variant="ghost"
          icon="sliders"
          aria-pressed={edit}
          iconOnly
          title={l("layout")}
          aria-label={l("layout")}
          onClick={() => configure(!edit)}
        />
        <Button
          size="sm"
          variant="ghost"
          icon="book"
          iconOnly
          title={l("articles")}
          aria-label={l("articles")}
          onClick={articles}
        />
      </div>
      <div className="sd-bar">
        <HistoryTools item={item} />
      </div>
      {edit &&
        available.map((k, i) => (
          <OrderRow
            key={k}
            index={i}
            count={available.length}
            move={(step) => move(i, step)}
            title={label(k)}
            checked={!layout.hidden.includes(k)}
            disabled={busy}
            change={(on) =>
              void run(() =>
                q.changeLayout({
                  hidden: on ? layout.hidden.filter((v) => v !== k) : [...layout.hidden, k],
                }),
              )
            }
          />
        ))}
      <Alert value={error} />
      {available
        .filter((k) => !layout.hidden.includes(k))
        .map((k) =>
          k === "panels" ? (
            <Panels key={k} item={item} />
          ) : (
            <section className="sd-block" key={k}>
              <Disclosure summary={label(k)} defaultOpen={k === "details" || k === "contact"}>
                <div className="sd-inspect-detail">
                  {k === "details" && (
                    <>
                      <Values
                        values={{
                          state: show(d.state),
                          importance: d.priority && d.priority !== "none" ? show(d.priority) : undefined,
                          slaPolicy: d.slaName,
                          slaState: slaStatus(l, d.sla),
                          sla: d.slaDueAt ? time(d.slaDueAt) : undefined,
                          start: time(d.created),
                          updatedAt: time(d.updated),
                          snoozeTime: d.snooze ? time(d.snooze) : undefined,
                          waitTime: d.waiting ? time(d.waiting) : undefined,
                          channel: d.channel === "chat" ? l("messenger") : show(d.channel),
                          emailHeaders:
                            d.recipients?.map((h) => h.type.toUpperCase() + " " + h.email).join(", ") || undefined,
                          originChannel:
                            d.originChannel && d.originChannel !== d.channel ? show(d.originChannel) : undefined,
                          rating: d.rating,
                          ai: d.aiOutcome,
                        }}
                      />
                      {d.ticket && <Values values={d.ticket} />}
                      {d.tags.length > 0 && <Values values={{ tagThread: d.tags.map((t) => t.name).join(" · ") }} />}
                      <Values values={d.attributes} />
                    </>
                  )}
                  {k === "contact" &&
                    (d.contacts.length ? (
                      d.contacts.map((id) => <Customer key={id} item={item} id={id} />)
                    ) : (
                      <small>{l("empty")}</small>
                    ))}
                  {k === "related" && <RelatedCases related={d.related} open={open} />}
                  {k === "history" && <History item={item} url={d.url} />}
                  {k === "links" && <References item={item} escalate={escalate} />}
                </div>
              </Disclosure>
            </section>
          ),
        )}
    </div>
  );
}
function RelatedCases({ related, open }: { related: Details["related"]; open: Props["open"] }) {
  const { l } = useLabels();
  const groups = relatedGroups(related).filter((g) => g.cases.length);
  if (!groups.length) return <small>{l("noRelated")}</small>;
  return groups.map(({ heading, cases }) => <RelatedList key={heading} title={l(heading)} cases={cases} open={open} />);
}
function RelatedList({ title, cases, open }: { title: string; cases: Details["related"]; open: Props["open"] }) {
  const { l, shortTime, time } = useLabels();
  const [count, show] = useState(4);
  return (
    <section aria-label={title} className="sd-related">
      <small>{title}</small>
      {cases.slice(0, count).map((r) => {
        const info = relatedInfo(l, r);
        return (
          <Button key={r.externalId} variant="bare" className="sd-related-row" onClick={() => open(r)}>
            <Icon name={r.linked ? "link" : "person"} size={16} />
            <span>
              <strong>{info.title}</strong>
              <small>
                {info.subtitle}
                {r.updatedAt && (
                  <time dateTime={r.updatedAt} title={time(r.updatedAt)}>
                    {shortTime(r.updatedAt)}
                  </time>
                )}
              </small>
            </span>
            <Icon name="chevronRight" size={14} />
          </Button>
        );
      })}
      {cases.length > count && (
        <Button size="sm" variant="link" onClick={() => show(count + 8)}>
          {l("showMoreCases")} · {cases.length - count}
        </Button>
      )}
    </section>
  );
}
function Customer({ item, id }: { item: OpenCase; id: string }) {
  const { l, time, message, show } = useLabels();
  const { data, error } = useCaseRead<Contact>(item, "contact", { contact: id });
  if (error) return <Alert value={message(error)} />;
  if (!data) return <small>{l("loading")}</small>;
  const { card, notes, segments } = data;
  if (card.state !== "ready") return <small>{show(card.state)}</small>;
  const { value } = card;
  return (
    <Stack>
      <div className="sd-contact">
        <Avatar aria-hidden="true" name={value.name || value.externalId} />
        <strong>{value.name || value.externalId}</strong>
      </div>
      <Values values={{ email: value.email, phone: value.phone, externalId: value.external }} />
      {value.location && <Values values={value.location} />}
      {value.attributes && <Values values={value.attributes} />}
      {!!value.tags.length && <Values values={{ tagContact: value.tags.map((t) => t.name).join(" · ") }} />}
      {data.companies?.state === "ready" && (
        <Values values={{ companies: data.companies.value.map((v) => v.name).join(" · ") }} />
      )}
      {data.companies && data.companies.state !== "ready" && (
        <small>
          {l("companies")} · {show(data.companies.state)}
        </small>
      )}
      {segments && (
        <p>
          {l("segments")} ·{" "}
          {segments.state !== "ready"
            ? show(segments.state)
            : segments.value.map((t) => t.name).join(", ") || l("empty")}
        </p>
      )}
      {notes && (
        <Disclosure summary={l("contactNotes")}>
          {notes.state === "ready"
            ? notes.value.map((n) => (
                <p className="sd-copy" key={n.id}>
                  {time(n.at)} · {n.body}
                </p>
              ))
            : show(notes.state)}
        </Disclosure>
      )}
    </Stack>
  );
}
function History({ item, url }: { item: OpenCase; url: string }) {
  const { l, message, show, time } = useLabels();
  const audit = useCaseRead<Receipt[]>(item, "history");
  const [choice, choose] = useState<Receipt>();
  const { run, busy, error } = useAction();
  const reconcile = (confirmed: boolean) =>
    void run(async () => {
      if (!choice) return;
      await item.api.post("reconcile", { id: choice.id, confirmed }, item.query);
      choose(undefined);
      await audit.refetch();
    });
  if (audit.isError) return <Alert value={message(audit.error)} />;
  return (
    <Stack>
      <Button size="sm" variant="link" onClick={() => void audit.refetch()}>
        {l("refresh")}
      </Button>
      {!audit.data?.length && <small>{l(audit.isPending ? "loading" : "empty")}</small>}
      {audit.data?.map((r) => (
        <div key={r.id}>
          <strong>
            {show(r.action)} · {show(r.state)}
          </strong>
          <small>
            {r.senderId} · {time(r.updatedAt)} · {r.providerId ?? r.reason}
          </small>
          {r.state === "uncertain" && r.actor === item.queue.userId && (
            <Button size="sm" onClick={() => choose(r)}>
              {l("verify")}
            </Button>
          )}
        </div>
      ))}
      {choice && (
        <Modal
          title={l("verify")}
          close={() => choose(undefined)}
          actions={
            <>
              <Button disabled={busy} onClick={() => reconcile(false)}>
                {l("absent")}
              </Button>
              <Button disabled={busy} onClick={() => reconcile(true)}>
                {l("observed")}
              </Button>
            </>
          }
        >
          <p>{l("uncertain")}</p>
          <External url={url}>{l("openExternal")}</External>
          <Values
            values={{ id: choice.id, operator: choice.senderId, tools: choice.action, date: time(choice.updatedAt) }}
          />
          <Alert value={error} />
        </Modal>
      )}
    </Stack>
  );
}
function Destination({ r, orgId }: { r: Reference; orgId: string }) {
  if (r.url) return <External url={r.url}>{r.name}</External>;
  if (r.channelId)
    return (
      <Link to="/org/$orgId/c/$channelId" params={{ orgId, channelId: r.channelId }} search={{ m: r.id }}>
        {r.name}
      </Link>
    );
  if (r.type === "task" && r.number)
    return (
      <Link to="/org/$orgId/issues/$number" params={{ orgId, number: String(r.number) }}>
        {r.name}
      </Link>
    );
  if (r.type === "file")
    return (
      <Link to="/org/$orgId/drive/$fileId" params={{ orgId, fileId: r.id }}>
        {r.name}
      </Link>
    );
  if (r.type === "wiki")
    return (
      <Link to="/org/$orgId/wiki/$slug" params={{ orgId, slug: r.id }}>
        {r.name}
      </Link>
    );
  if (r.type === "mission")
    return (
      <Link to="/org/$orgId/missions" params={{ orgId }}>
        {r.name}
      </Link>
    );
  return <span>{r.name}</span>;
}
function References({ item, escalate }: { item: OpenCase; escalate: () => void }) {
  const { data, error } = useCaseRead<Links>(item, "links");
  const { message, l, show } = useLabels();
  if (error) return <Alert value={message(error)} />;
  return (
    <Stack>
      {data?.links.map((r) => (
        <div key={r.type + r.id}>
          {show(r.type)} · <Destination r={r} orgId={item.queue.orgId} />
        </div>
      ))}
      {!data?.links.length && <small>{l("empty")}</small>}
      {hasRight(item.queue.account.policy, "escalateCase") && item.queue.account.policy?.grants.includes("share") && (
        <Button size="sm" onClick={escalate}>
          {l("escalate")}
        </Button>
      )}
    </Stack>
  );
}
function Assistant({ item, draft, translated, task, changeTask, compose }: Props & { task: Task }) {
  const { l, locale, show } = useLabels();
  const [language, lang] = useState(locale);
  const [text, write] = useState(task === "translate" ? translated : task === "improve" ? draft : "");
  const [context, share] = useState(task !== "translate" && task !== "improve");
  const { answer, ask, cancel, busy } = useSupportAnswer(item);
  const { error, run } = useAction();
  const required = !context || task === "mention" || task === "improve" || task === "translate";
  return (
    <Stack>
      <strong>{l("chatInfo")}</strong>
      <p>{l("assistantHint")}</p>
      <Choice label={l("assistant")} items={options(tasks, l)} value={task} change={(v) => changeTask(v as Task)} />
      <Line label={l("language")} value={language} change={lang} limit={64} />
      <Line label={l("ask")} value={text} change={write} lines={6} limit={25000} />
      <Check title={l("context")} checked={context} change={share} />
      <Bar>
        <Button
          variant="agent"
          disabled={busy || !language.trim() || (required && !text.trim())}
          onClick={() => void run(() => ask({ task, text, language, shareContext: context }))}
        >
          {l(task)}
        </Button>
        {busy && <Button onClick={cancel}>{l("cancel")}</Button>}
      </Bar>
      <Alert value={error} />
      {answer && (
        <div className="sd-card">
          <strong>
            {answer.name} · {show(answer.task)}
          </strong>
          <small>
            {l("context")} · {answer.events} {answer.clipped && l("clipped")}
          </small>
          <div className="sd-copy">{answer.text}</div>
          {item.queue.account.policy?.grants.includes("reply") && (
            <Button onClick={() => compose(answer.text)}>{l("copyReply")}</Button>
          )}
        </div>
      )}
    </Stack>
  );
}
