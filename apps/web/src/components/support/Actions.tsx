import {
  actionForm,
  allowedActions,
  canReview,
  type Destination,
  destinations,
  escalation,
  type Kind,
  operation,
  refs,
} from "@agenteschat/client/lib/support-actions";
import { type OpenCase, type ReviewControl, useCaseRead, useLibrary } from "@agenteschat/client/lib/support-desk";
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
  named,
  options,
  useAction,
  useLabels,
  Values,
} from "./common";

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
  const [text, write] = useState("");
  const [query, search] = useState("");
  const { data, items, state } = useLibrary(item, source, query);
  const error = data.isError ? message(data.error) : !state ? l("loading") : state !== "ready" ? show(state) : "";
  return (
    <Modal title={l(source)} close={close}>
      <Line label={l("search")} value={text} change={write} type="search" />
      <Button onClick={() => search(text.trim())}>{l("search")}</Button>
      {source === "macros" && <small>{l("macroNotice")}</small>}
      <Alert value={error} />
      {!items.length && !error && <small>{l("noResults")}</small>}
      {items.map((r) => (
        <div className="sd-card" key={r.id}>
          <strong>{r.name}</strong>
          <div className="sd-copy">{r.body || r.description}</div>
          {r.url && <External url={r.url}>{l("resource")}</External>}
          <Button
            disabled={!r.url && !r.body}
            onClick={() => insert(r.url ? [r.name, r.url].join(" ") : (r.body ?? ""))}
          >
            {l("add")}
          </Button>
        </div>
      ))}
      {data.hasNextPage && (
        <Button loading={data.isFetchingNextPage} onClick={() => void data.fetchNextPage()}>
          {l("more")}
        </Button>
      )}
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
  const { l } = useLabels();
  const { account } = item.queue;
  const { busy, run, error } = useAction();
  const choices = allowedActions(account, data);
  const [kind, select] = useState<Kind | undefined>(snooze && choices.includes("snooze") ? "snooze" : choices[0]);
  const now = useNow(60_000);
  const [a, update] = useState(() => actionForm(data));
  const change = (patch: Partial<typeof a>) => update((v) => ({ ...v, ...patch }));
  const create = kind === "create" || kind === "convert";
  const list = useResources(
    item,
    kind === "tag" ? "tags" : "types",
    "",
    !!(create || kind === "ticket" || kind === "tag"),
  );
  const type = list.items.find((r) => r.id === a.ticketId);
  const action = kind === undefined ? undefined : operation(kind, a);
  const prepare = async () => {
    if (!action) return;
    await review.prepare([item.query], action);
    close();
  };
  return (
    <Modal
      title={l("actions")}
      close={close}
      actions={
        kind && (
          <Button
            loading={busy}
            disabled={disabled || review.busy || !canReview(kind, a, now, type)}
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
        <External url={data.url}>{l("openExternal")}</External>
      </Bar>
      {kind ? (
        <Choice
          label={l("actions")}
          items={options(choices, l)}
          value={kind}
          change={(v) => {
            select(v as Kind);
            update(actionForm(data));
          }}
        />
      ) : (
        <small>{l("readOnly")}</small>
      )}
      {kind === "assign" && (
        <>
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
        </>
      )}
      {kind === "snooze" && (
        <Line type="datetime-local" label={l("until")} value={a.date} change={(date) => change({ date })} />
      )}
      {kind === "tag" && (
        <Choice
          label={l("tag")}
          value={a.id}
          change={(id) => change({ id })}
          items={[choiceOf(l("select")), ...named(a.remove ? data.tags : list.items)]}
        />
      )}
      {kind === "link" && <Line label={l("ticket")} value={a.id} change={(id) => change({ id })} />}
      {(kind === "tag" || kind === "link") && (
        <Check
          title={l(kind === "link" ? "unlink" : "remove")}
          checked={a.remove}
          change={(remove) => change({ remove, id: "" })}
        />
      )}
      {(kind === "outbound" || kind === "contact") && (
        <Choice
          label={l("contact")}
          value={a.contact}
          items={data.contacts.map((value) => ({ value, label: value }))}
          change={(contact) => change({ contact })}
        />
      )}
      {kind === "contact" && (
        <>
          <Line label={l("name")} value={a.name} change={(name) => change({ name })} />
          <Line label={l("email")} value={a.email} change={(email) => change({ email })} />
          <Line label={l("phone")} value={a.phone} change={(phone) => change({ phone })} />
        </>
      )}
      {kind === "outbound" && (
        <Choice
          label={l("channel")}
          value={a.channel}
          change={(channel) => change({ channel })}
          items={[
            { value: "email", label: l("email") },
            { value: "in_app", label: "Messenger" },
          ]}
        />
      )}
      {create && (
        <>
          <Choice
            label={l("ticket")}
            value={a.ticketId}
            change={(ticketId) => change({ ticketId, attributes: {} })}
            items={[
              choiceOf(l("select")),
              ...list.items.map((t) => ({ value: t.id, label: t.name + " · " + t.category })),
            ]}
          />
          {type?.fields
            ?.filter((f) => !f.name.startsWith("_default_"))
            .map((f) => {
              const label = f.name + (f.required ? " *" : "");
              const set = (value: string | number | boolean) =>
                change({ attributes: { ...a.attributes, [f.name]: value } });
              if (f.type === "boolean")
                return (
                  <Choice
                    key={f.name}
                    label={label}
                    items={[
                      choiceOf(l("select")),
                      { value: "true", label: l("enabled") },
                      { value: "false", label: l("none") },
                    ]}
                    value={String(a.attributes[f.name] ?? "")}
                    change={(v) => set(v === "" ? "" : v === "true")}
                  />
                );
              const number = ["integer", "decimal", "number"].includes(f.type ?? "");
              return (
                <Line
                  key={f.name}
                  label={label}
                  type={number ? "number" : "text"}
                  value={String(a.attributes[f.name] ?? "")}
                  change={(v) => set(number && v ? Number(v) : v)}
                />
              );
            })}
        </>
      )}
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
        <>
          <Choice
            label={l("assign")}
            value={a.assignee}
            items={[choiceOf(l("none")), ...named(account.admins)]}
            change={(assignee) => change({ assignee })}
          />
          {type?.states?.length ? (
            <Choice
              label={l("ticketState")}
              value={a.stateId}
              items={[choiceOf(l("none")), ...named(type.states)]}
              change={(stateId) => change({ stateId })}
            />
          ) : (
            <Line label={l("ticketState")} value={a.stateId} change={(stateId) => change({ stateId })} />
          )}
        </>
      )}
      {(kind === "attributes" || kind === "ticket" || kind === "contact") && (
        <>
          <Line label={l("key")} value={a.key} change={(key) => change({ key })} limit={150} />
          <Line label={l("value")} value={a.value} change={(value) => change({ value })} />
        </>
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
