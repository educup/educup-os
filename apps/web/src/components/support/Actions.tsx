import {
  actionForm,
  allowedActions,
  canReview,
  contactOptions,
  type Destination,
  destinations,
  editCatalog,
  editField,
  escalation,
  fieldValue,
  type Kind,
  localDate,
  operation,
  personName,
  priorities,
  refs,
  snoozeChoices,
} from "@agenteschat/client/lib/support-actions";
import {
  type OpenCase,
  type ReviewControl,
  useCaseRead,
  useLibrary,
  usePeople,
  useTemplates,
} from "@agenteschat/client/lib/support-desk";
import { managedGroups } from "@agenteschat/client/lib/support-managed";
import type { Details, Escalation, Links, Lookup, Resource, ResourceKind } from "@agenteschat/client/lib/support-types";
import { Button } from "@agenteschat/ui";
import { hasRight } from "@agenteschat/ui/support-access";
import { useState } from "react";
import { useNow } from "@/hooks/useNow";
import {
  Alert,
  Bar,
  Check,
  Choice,
  choiceOf,
  External,
  Line,
  Modal,
  More,
  named,
  options,
  useAction,
  useLabels,
  Values,
} from "./common";
import { ManagedDialog } from "./Managed";
import { AddressEditor, HistoryCheck, PersonPicker } from "./Recipients";

function useResources(item: OpenCase, source: ResourceKind, query = "", enabled = true) {
  const { l, message, show } = useLabels();
  const r = useCaseRead<Lookup<Resource[]>>(item, "resources", { source, query }, enabled);
  const error = !enabled
    ? ""
    : r.isError
      ? message(r.error)
      : !r.data
        ? l("loading")
        : r.data.state !== "ready"
          ? show(r.data.state)
          : "";
  return { items: !error && r.data?.state === "ready" ? r.data.value : [], error };
}

export function Library({
  item,
  source,
  close,
  insert,
}: {
  item: OpenCase;
  source: "macros" | "articles";
  close: () => void;
  insert: (value: string) => void;
}) {
  const { l, show, message } = useLabels();
  const t = useTemplates(item);
  const { busy, run, error: warning } = useAction();
  const [sig, sign] = useState(item.queue.layout.signature ?? "");
  const [signature, customize] = useState(false);
  const { data, items, state, idle, text, edit, submit, disabled, limit } = useLibrary(item, source);
  const error = data.isError ? message(data.error) : !state ? l("loading") : state !== "ready" ? show(state) : "";
  return (
    <Modal title={l(source)} close={close}>
      <form
        className="sd-library-search"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Line
          label={l(source === "macros" ? "searchMacros" : "searchArticles")}
          value={text}
          change={edit}
          limit={limit}
          type="search"
        />
        <Button type="submit" disabled={disabled}>
          {l("find")}
        </Button>
      </form>
      {source === "macros" && (
        <>
          <small>{l("macroNotice")}</small>
          <Bar>
            {t.allowed && (
              <Button size="sm" onClick={() => t.toggle(!t.open)}>
                {l("manageMacros")}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => customize(!signature)}>
              {l("signature")}
            </Button>
            {item.queue.layout.signature && (
              <Button size="sm" onClick={() => insert(item.queue.layout.signature ?? "")}>
                {l("addSignature")}
              </Button>
            )}
          </Bar>
          {signature && (
            <>
              <Line label={l("signature")} lines={3} limit={500} value={sig} change={sign} />
              <Button
                loading={busy}
                onClick={() =>
                  void run(async () => {
                    await item.queue.changeLayout({ signature: sig.trim() });
                    customize(false);
                  })
                }
              >
                {l("save")}
              </Button>
            </>
          )}
          {t.allowed && t.open && (
            <>
              <small>
                {t.audienceName} · {l("templateInfo")}
              </small>
              <Choice
                label={l("localTemplate")}
                value={t.key}
                change={t.pick}
                items={[choiceOf(l("newTemplate")), ...t.rows.map((v) => ({ value: v.key, label: v.data.name }))]}
              />
              <Line label={l("name")} value={t.name} change={t.rename} limit={180} />
              <Line label={l("message")} value={t.body} change={t.edit} lines={5} limit={12000} />
              <Bar>
                <Button
                  variant="primary"
                  disabled={!t.body.trim() || !t.name.trim()}
                  loading={busy}
                  onClick={() =>
                    void run(async () => {
                      await t.save(false);
                      await data.refetch();
                    })
                  }
                >
                  {l("save")}
                </Button>
                {t.key && (
                  <Button
                    variant="danger"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await t.save(true);
                        await data.refetch();
                      })
                    }
                  >
                    {l("remove")}
                  </Button>
                )}
              </Bar>
            </>
          )}
          <Alert value={warning} />
        </>
      )}
      {idle ? <small>{l("articleHint")}</small> : <Alert value={error} />}
      {!idle && !items.length && !error && !data.hasNextPage && (
        <small>{l(source === "macros" ? "noMacros" : "noArticles")}</small>
      )}
      {items.map((r) => (
        <div className="sd-card" key={r.id}>
          <strong>
            {r.local ? l("localTemplate") + " · " : ""}
            {r.name}
          </strong>
          <div className="sd-copy">{r.body || r.description}</div>
          {r.url && <External url={r.url}>{l("openArticle")}</External>}
          <Button
            disabled={!r.url && !r.body}
            onClick={() => insert(r.url ? [r.name, r.url].join(" ") : (r.body ?? ""))}
          >
            {l("add")}
          </Button>
        </div>
      ))}
      {data.hasNextPage && <More loading={data.isFetchingNextPage} load={() => data.fetchNextPage()} />}
    </Modal>
  );
}
type Props = {
  item: OpenCase;
  data: Details;
  close: () => void;
  review: ReviewControl;
  snooze: boolean;
  link: () => void;
  article: () => void;
  disabled: boolean;
};
export function ActionDialog({ item, data, close, review, snooze, link, article, disabled }: Props) {
  const { l, time } = useLabels();
  const { account } = item.queue;
  const { busy, run, error } = useAction();
  const choices = allowedActions(account, data);
  const [manage, openTools] = useState(false);
  const canManage = managedGroups(account, data).length > 0;
  const [kind, select] = useState<Kind | undefined>(snooze && choices.includes("snooze") ? "snooze" : choices[0]);
  const now = useNow(60_000);
  const [a, update] = useState(() => actionForm(data));
  const change = (patch: Partial<typeof a>) => update((v) => ({ ...v, ...patch }));
  const create = kind === "create" || kind === "convert";
  const list = useResources(
    item,
    kind === "tag" || kind === "contactTag" ? "tags" : kind === "attributes" ? "attributes" : "types",
    "",
    !!(
      create ||
      kind === "changeType" ||
      kind === "attributes" ||
      kind === "ticket" ||
      kind === "tag" ||
      kind === "contactTag"
    ),
  );
  const { type, types, definitions, pick, fields, tags, duplicates } = editCatalog(data, a, kind, list.items);
  const people = usePeople(item.queue, kind === "participant" && !a.remove);
  const [checked, verify] = useState(false);
  const contacts = contactOptions(data);
  const [person, pickPerson] = useState("");

  const action = kind === undefined ? undefined : operation(kind, a);
  const prepare = async () => {
    if (!action) return;
    await review.prepare([item.query], action);
    close();
  };
  if (manage && canManage)
    return (
      <ManagedDialog
        item={item}
        data={data}
        close={close}
        back={() => openTools(false)}
        review={review}
        disabled={disabled}
      />
    );
  return (
    <Modal
      title={l("actions")}
      close={close}
      actions={
        kind && (
          <Button
            loading={busy}
            disabled={disabled || review.busy || !canReview(kind, a, now, type) || (kind === "merge" && !checked)}
            variant="primary"
            onClick={() => void run(prepare)}
          >
            {l("review")}
          </Button>
        )
      }
    >
      <Bar>
        {hasRight(account.policy, "escalateCase") && account.policy?.grants.includes("share") && (
          <Button onClick={link}>{l("escalate")}</Button>
        )}
        <Button onClick={article}>{l("articles")}</Button>
        {canManage && (
          <Button onClick={() => openTools(true)} disabled={disabled}>
            {l("supervisorTools")}
          </Button>
        )}
        <External url={data.url}>{l("openExternal")}</External>
      </Bar>
      {data.kind === "conversation" && <small>{l("providerExtras")}</small>}
      {kind ? (
        <Choice
          label={l("actions")}
          items={options(choices, l).map((o) => (o.value === "priority" ? { ...o, label: l("setPriority") } : o))}
          value={kind}
          change={(v) => {
            select(v as Kind);
            update({ ...actionForm(data), ...(v === "changeType" ? { ticketId: "" } : {}) });
            people.set("");
            verify(false);
            pickPerson("");
          }}
        />
      ) : (
        <small>{l("readOnly")}</small>
      )}
      {kind === "assign" && (
        <div className="sd-pair">
          <Choice
            label={l("assign")}
            value={a.type}
            change={(type) => change({ type, id: "" })}
            items={[
              { value: "admin", label: l("members") },
              { value: "team", label: l("teams") },
            ]}
          />
          <Choice
            label={l("destination")}
            value={a.id}
            change={(id) => change({ id })}
            items={[
              choiceOf(l("select")),
              ...(a.type === "team"
                ? named(account.teams)
                : [{ value: "0", label: l("unassigned") }, ...named(account.admins)]),
            ]}
          />
        </div>
      )}
      {kind === "priority" && (
        <Choice
          label={l("setPriority")}
          value={a.priority}
          change={(priority) => change({ priority })}
          items={options(priorities, l)}
        />
      )}
      {kind === "participant" && (
        <>
          {contacts.length > 1 && (
            <Check
              title={l("removePerson")}
              checked={a.remove}
              change={(remove) => {
                change({ remove, id: "" });
                pickPerson("");
                people.set("");
              }}
            />
          )}
          {a.remove ? (
            <Choice
              label={l("contact")}
              items={[choiceOf(l("select")), ...named(contacts)]}
              value={a.id}
              change={(id) => change({ id })}
            />
          ) : person ? (
            <Bar>
              <strong>{person}</strong>
              <Button
                onClick={() => {
                  pickPerson("");
                  change({ id: "" });
                }}
              >
                {l("remove")}
              </Button>
            </Bar>
          ) : (
            <PersonPicker
              people={people}
              exclude={data.contacts}
              select={(v) => {
                pickPerson(personName(v));
                change({ id: v.id });
              }}
            />
          )}
        </>
      )}
      {kind === "merge" && (
        <>
          <Alert value={l("mergeWarning")} />
          <Choice
            label={l("destination")}
            items={[choiceOf(l("select")), ...named(duplicates)]}
            value={a.id}
            change={(id) => {
              verify(false);
              change({ id, version: duplicates.find((v) => v.id === id)?.version ?? 0 });
            }}
          />
          {a.id && (
            <>
              <HistoryCheck queue={item.queue} target={item.query} />
              <HistoryCheck queue={item.queue} target={{ externalId: a.id, version: a.version }} />
              <Check title={l("oneWayMerge")} checked={checked} change={verify} />
            </>
          )}
        </>
      )}
      {kind === "snooze" && (
        <>
          <Bar>
            {snoozeChoices(now).map((v) => (
              <Button key={v} size="sm" onClick={() => change({ date: localDate(v) })}>
                {time(v / 1000)}
              </Button>
            ))}
          </Bar>
          <Line
            type="datetime-local"
            label={l("until") + " · " + Intl.DateTimeFormat().resolvedOptions().timeZone}
            value={a.date}
            change={(date) => change({ date })}
          />
        </>
      )}
      {(kind === "tag" || kind === "contactTag") && (
        <>
          <Line type="search" label={l("filterTag")} value={a.term} change={(term) => change({ term, id: "" })} />
          <Choice
            label={l("tag")}
            value={a.id}
            change={(id) => change({ id })}
            items={[choiceOf(l("select")), ...named(tags)]}
          />
        </>
      )}
      {kind === "link" && <Line label={l("ticket")} value={a.id} change={(id) => change({ id })} />}
      {(kind === "tag" || kind === "contactTag" || kind === "link") && (
        <Check
          title={l(kind === "link" ? "unlink" : "remove")}
          checked={a.remove}
          change={(remove) => change({ remove, id: "" })}
        />
      )}
      {(kind === "outbound" || kind === "contact" || kind === "contactTag") && (
        <Choice
          label={l("contact")}
          value={a.contact}
          items={named(contacts)}
          change={(contact) => change({ contact, id: "", cc: [], bcc: [], name: "", phone: "", email: "" })}
        />
      )}
      {kind === "contact" && (
        <>
          <Line label={l("name")} value={a.name} change={(name) => change({ name })} />
          {account.dataFields?.includes("email") && (
            <Line label={l("email")} value={a.email} change={(email) => change({ email })} />
          )}
          {account.dataFields?.includes("phone") && (
            <Line label={l("phone")} value={a.phone} change={(phone) => change({ phone })} />
          )}
        </>
      )}
      {kind === "outbound" && <AddressEditor queue={item.queue} a={a} change={change} />}
      {(create || kind === "changeType") && (
        <Choice
          label={l("ticket")}
          value={a.ticketId}
          change={(ticketId) => change({ ticketId, stateId: "", attributes: {} })}
          items={[
            choiceOf(l("select")),
            ...types.map((t) => ({ value: t.id, label: [t.name, t.category].filter(Boolean).join(" · ") })),
          ]}
        />
      )}
      {pick && fields.length > 0 && (
        <Choice
          label={l("chooseAttribute")}
          value={a.key}
          items={[choiceOf(l("select")), ...fields.map((f) => ({ value: f.name, label: f.name }))]}
          change={(key) => change({ key, attributes: {} })}
        />
      )}
      {(pick || create || kind === "changeType") &&
        definitions.map((f) => {
          const label = f.name + (!pick && f.required ? " *" : "") + (f.visible ? " · " + l("visibleToCustomer") : "");
          const value = fieldValue(f, a.attributes[f.name]);
          const set = (v: string) => change({ attributes: { ...a.attributes, [f.name]: editField(f, v) } });
          if (f.supported === false)
            return (
              <small key={f.name}>
                {label} · {l("externalField")}
              </small>
            );
          if (f.type === "list" || f.type === "boolean") {
            const values =
              f.type === "boolean"
                ? [
                    { value: "true", label: l("yes") },
                    { value: "false", label: l("no") },
                  ]
                : (f.values ?? []).map((v) => ({ value: v, label: v }));
            return (
              <Choice
                key={f.name}
                label={label}
                items={[choiceOf(l("select")), ...values]}
                value={value}
                change={set}
              />
            );
          }
          const number = ["integer", "decimal", "number"].includes(f.type ?? "");
          return (
            <Line
              key={f.name}
              label={label}
              type={number ? "number" : f.type === "datetime" ? "datetime-local" : "text"}
              limit={1000}
              value={value}
              change={set}
            />
          );
        })}
      {(kind === "outbound" || kind === "attributes" || create) && (
        <Line label={l("subject")} value={a.subject} change={(subject) => change({ subject })} />
      )}
      {(kind === "outbound" || create) && (
        <Line
          label={l(kind === "outbound" ? "message" : "description")}
          lines={5}
          value={a.body}
          change={(body) => change({ body })}
        />
      )}
      {kind === "ticket" && (
        <Choice
          label={l("assign")}
          value={a.assignee}
          items={[choiceOf(l("none")), ...named(account.admins)]}
          change={(assignee) => change({ assignee })}
        />
      )}
      {(kind === "ticket" || kind === "changeType") && type && (
        <Choice
          label={l("ticketState")}
          value={a.stateId}
          items={[choiceOf(l("select")), ...named(type.states ?? [])]}
          change={(stateId) => change({ stateId })}
        />
      )}
      <Alert value={error || list.error} />
    </Modal>
  );
}
export function LinkDialog({ item, close }: { item: OpenCase; close: () => void }) {
  const { l, message } = useLabels();
  const { run, busy, error } = useAction();
  const { data, error: failure, refetch } = useCaseRead<Links>(item, "links");
  const [kind, select] = useState<Destination>("task");
  const [type, choose] = useState("task");
  const [id, identify] = useState("");
  const [channel, target] = useState("");
  const [title, name] = useState("");
  const [body, describe] = useState("");
  const [thread, reply] = useState("");
  const [plan, show] = useState<Escalation>();
  const channels = data?.destinations.filter((c) => (kind === "forum") === (c.layout === "forum")) ?? [];
  const allowed =
    kind === "associate"
      ? id.trim()
      : body.trim() && (kind === "channel" || title.trim()) && (kind === "task" || channel);
  const commit = async () => {
    if (!plan) {
      const intent = escalation(kind, type, id, channel, title, body, thread);
      show(await item.api.post<Escalation>("links/review", intent, item.query));
      return;
    }
    await item.api.post("links/apply", { token: plan.token, intent: plan.intent }, item.query);
    await refetch();
    close();
  };
  return (
    <Modal
      title={l(plan ? "reviewChanges" : "escalate")}
      close={close}
      actions={
        <Button variant="primary" disabled={!allowed} loading={busy} onClick={() => void run(commit)}>
          {l(plan ? "confirm" : "review")}
        </Button>
      }
    >
      <p>{l("linkNote")}</p>
      {plan ? (
        <>
          <strong>
            {plan.target.name} · {plan.target.visibility || plan.target.type}
          </strong>
          {plan.target.audience && (
            <>
              <Values values={plan.target.audience} />
              <p className="sd-warning">{l("externalAudience")}</p>
            </>
          )}
          <Values values={plan.intent} />
        </>
      ) : (
        <>
          <Choice
            label={l("destination")}
            items={options(destinations, l)}
            value={kind}
            change={(v) => {
              select(v as Destination);
              target("");
            }}
          />
          {kind === "associate" ? (
            <>
              <Choice label={l("reference")} value={type} change={choose} items={options(refs, l)} />
              <Line label={l("reference")} value={id} change={identify} limit={240} />
            </>
          ) : (
            <>
              {(kind === "channel" || kind === "forum") && (
                <Choice
                  label={l("channel")}
                  items={[choiceOf(l("select")), ...named(channels)]}
                  value={channel}
                  change={target}
                />
              )}
              {kind === "channel" ? (
                <Line label={l("thread")} value={thread} change={reply} />
              ) : (
                <Line label={l("subject")} value={title} change={name} />
              )}
              <Line label={l("message")} value={body} lines={6} change={describe} />
            </>
          )}
        </>
      )}
      <Alert value={error || (failure ? message(failure) : "")} />
    </Modal>
  );
}
