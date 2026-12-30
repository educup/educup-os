import {
  type ActionForm,
  actionForm,
  allowedActions,
  canReview,
  contactOptions,
  editCatalog,
  editField,
  type FormChange,
  fieldValue,
  type Kind,
  localDate,
  operation,
  personName,
  priorities,
  recipientChoices,
  snoozeChoices,
} from "@agenteschat/client/lib/support-actions";
import {
  type OpenCase,
  type Queue,
  type ReviewControl,
  useCaseRead,
  useComparedHistory,
  useNewMessage,
  usePeople,
} from "@agenteschat/client/lib/support-desk";
import { managedGroups } from "@agenteschat/client/lib/support-managed";
import type { Details, Lookup, Resource, Target } from "@agenteschat/client/lib/support-types";
import { useWriting } from "@agenteschat/client/lib/support-writing";
import { hasRight } from "@agenteschat/ui/support-access";
import { useState } from "react";
import { Button } from "@/ui";
import { LabeledInput } from "@/ui/LabeledInput";
import { confirmAction } from "../settings/parts";
import { useNow } from "../shared/hooks";
import {
  Body,
  Check,
  External,
  Field,
  join,
  More,
  Named,
  Notice,
  Pick,
  Stack,
  useAction,
  useLabels,
  useStepBack,
} from "./common";
import { Supervisor } from "./Managed";
import { Formatting } from "./Writing";

export function Actions({ item, control, disabled }: { item: OpenCase; control: ReviewControl; disabled: boolean }) {
  const { l, label } = useLabels();
  const d = item.details;
  const [choice, choose] = useState<Kind>();
  const [manage, open] = useState(false);
  if (!d) return null;
  const list = allowedActions(item.queue.account, d);
  const kind = choice && list.includes(choice) ? choice : list[0];
  const canManage = managedGroups(item.queue.account, d).length > 0;
  if (manage && canManage)
    return <Supervisor item={item} control={control} data={d} back={() => open(false)} disabled={disabled} />;
  const entry = canManage ? (
    <Button wrap variant="text" label={l("supervisorTools")} disabled={disabled} onPress={() => open(true)} />
  ) : null;
  const handoff =
    d.kind === "conversation" ? (
      <>
        <Notice>{l("providerExtras")}</Notice>
        <External url={d.url} name={l("openExternal")} />
      </>
    ) : null;
  if (!kind)
    return (
      <Stack>
        {entry ?? <Notice>{l("readOnly")}</Notice>}
        {handoff}
      </Stack>
    );
  return (
    <Stack>
      {entry}
      <Pick
        title={l("actions")}
        values={list}
        display={(v) => (v === "priority" ? l("setPriority") : label(v))}
        value={kind}
        change={choose}
      />
      <Edit key={kind} item={item} control={control} kind={kind} data={d} disabled={disabled} />
      {handoff}
    </Stack>
  );
}
function Edit({
  item,
  control,
  kind,
  data,
  disabled,
}: {
  item: OpenCase;
  control: ReviewControl;
  kind: Kind;
  data: Details;
  disabled: boolean;
}) {
  const { l, label, message } = useLabels();
  const { run, busy, error } = useAction();
  const now = useNow(60_000);
  const [a, set] = useState(() => ({ ...actionForm(data), ...(kind === "changeType" ? { ticketId: "" } : {}) }));
  const change = (patch: Partial<typeof a>) => set((v) => ({ ...v, ...patch }));
  const account = item.queue.account;
  const create = kind === "create" || kind === "convert";
  const load =
    kind === "tag" ||
    kind === "contactTag" ||
    kind === "ticket" ||
    kind === "attributes" ||
    kind === "changeType" ||
    create;
  const r = useCaseRead<Lookup<Resource[]>>(
    item,
    "resources",
    {
      source: kind === "tag" || kind === "contactTag" ? "tags" : kind === "attributes" ? "attributes" : "types",
      query: "",
    },
    load,
  );
  const list = !r.isError && r.data?.state === "ready" ? r.data.value : [];
  const { type, types, definitions, pick, fields, tags, duplicates } = editCatalog(data, a, kind, list);
  const contacts = contactOptions(data);
  const [checked, verify] = useState(false);
  const [person, pickPerson] = useState("");
  const people = usePeople(item.queue, kind === "participant" && !a.remove);
  const problem = !load
    ? ""
    : r.isError
      ? message(r.error)
      : !r.data
        ? l("loading")
        : r.data.state !== "ready"
          ? label(r.data.state)
          : "";
  return (
    <Stack>
      <Notice>{problem}</Notice>
      {kind === "assign" ? (
        <>
          <Pick
            title={l("destination")}
            values={["admin", "team"]}
            value={a.type}
            display={(v) => l(v === "admin" ? "members" : "teams")}
            change={(type) => change({ type, id: "" })}
          />
          <Named
            title={l("assign")}
            value={a.id}
            none={l("select")}
            items={a.type === "team" ? account.teams : [{ id: "0", name: l("unassigned") }, ...account.admins]}
            change={(id) => change({ id })}
          />
        </>
      ) : null}
      {kind === "priority" ? (
        <Pick
          title={l("setPriority")}
          value={a.priority}
          change={(priority) => change({ priority })}
          values={priorities}
        />
      ) : null}
      {kind === "participant" ? (
        <>
          {contacts.length > 1 ? (
            <Check
              title={l("removePerson")}
              value={a.remove}
              change={(remove) => {
                change({ remove, id: "" });
                people.set("");
                pickPerson("");
              }}
            />
          ) : null}
          {a.remove ? (
            <Named
              title={l("contact")}
              items={contacts}
              none={l("select")}
              value={a.id}
              change={(id) => change({ id })}
            />
          ) : person ? (
            <Button
              wrap
              variant="secondary"
              label={join(person, l("remove"))}
              onPress={() => {
                pickPerson("");
                change({ id: "" });
              }}
            />
          ) : (
            <People
              people={people}
              exclude={data.contacts}
              pick={(v) => {
                pickPerson(personName(v));
                change({ id: v.id });
              }}
            />
          )}
        </>
      ) : null}
      {kind === "merge" ? (
        <>
          <Notice>{l("mergeWarning")}</Notice>
          <Named
            title={l("destination")}
            items={duplicates}
            value={a.id}
            none={l("select")}
            change={(id) => {
              verify(false);
              change({ id, version: duplicates.find((v) => v.id === id)?.version ?? 0 });
            }}
          />
          {a.id ? (
            <>
              <Compare queue={item.queue} target={item.query} />
              <Compare queue={item.queue} target={{ externalId: a.id, version: a.version }} />
              <Check title={l("oneWayMerge")} value={checked} change={verify} />
            </>
          ) : null}
        </>
      ) : null}
      {kind === "snooze" ? (
        <>
          {snoozeChoices(now).map((v) => (
            <Button
              key={v}
              variant="secondary"
              label={new Date(v).toLocaleString()}
              onPress={() => change({ date: localDate(v) })}
            />
          ))}
          <Field
            title={join(l("until"), Intl.DateTimeFormat().resolvedOptions().timeZone)}
            value={a.date}
            change={(date) => change({ date })}
          />
        </>
      ) : null}
      {kind === "tag" || kind === "contactTag" ? (
        <>
          <Field title={l("filterTag")} value={a.term} change={(term) => change({ term, id: "" })} />
          <Named title={l("tag")} value={a.id} items={tags} none={l("select")} change={(id) => change({ id })} />
        </>
      ) : null}
      {kind === "link" ? <Field title={l("ticket")} value={a.id} change={(id) => change({ id })} /> : null}
      {kind === "link" || kind === "tag" || kind === "contactTag" ? (
        <Check title={l("remove")} value={a.remove} change={(remove) => change({ remove, id: "" })} />
      ) : null}
      {kind === "outbound" || kind === "contact" || kind === "contactTag" ? (
        <Named
          title={l("contact")}
          items={contacts}
          value={a.contact}
          change={(contact) => change({ contact, id: "", name: "", phone: "", email: "", cc: [], bcc: [] })}
        />
      ) : null}
      {kind === "contact" ? (
        <>
          <Field title={l("name")} value={a.name} change={(name) => change({ name })} />
          {account.dataFields?.includes("email") ? (
            <Field title={l("email")} value={a.email} change={(email) => change({ email })} />
          ) : null}
          {account.dataFields?.includes("phone") ? (
            <Field title={l("phone")} value={a.phone} change={(phone) => change({ phone })} />
          ) : null}
        </>
      ) : null}
      {kind === "outbound" ? <Addresses queue={item.queue} a={a} change={change} /> : null}
      {create || kind === "changeType" ? (
        <Named
          title={l("tickets")}
          value={a.ticketId}
          items={types.map((v) => ({ ...v, name: join(v.name, v.category) }))}
          none={l("select")}
          change={(ticketId) => change({ ticketId, stateId: "", attributes: {} })}
        />
      ) : null}
      {pick && fields.length ? (
        <Named
          title={l("chooseAttribute")}
          items={fields.map((f) => ({ id: f.name, name: f.name }))}
          none={l("select")}
          value={a.key}
          change={(key) => change({ key, attributes: {} })}
        />
      ) : null}
      {pick || create || kind === "changeType"
        ? definitions.map((f) => {
            const title = join(f.name + (!pick && f.required ? " *" : ""), f.visible && l("visibleToCustomer"));
            const value = fieldValue(f, a.attributes[f.name]);
            const put = (v: string) => change({ attributes: { ...a.attributes, [f.name]: editField(f, v) } });
            if (f.supported === false) return <Body key={f.name}>{join(title, l("externalField"))}</Body>;
            if (f.type === "list" || f.type === "boolean")
              return (
                <Pick
                  key={f.name}
                  title={title}
                  values={["", ...(f.type === "boolean" ? ["true", "false"] : (f.values ?? []))]}
                  display={(v) => (!v ? l("select") : f.type === "boolean" ? l(v === "true" ? "yes" : "no") : v)}
                  value={value}
                  change={put}
                />
              );
            return <Field key={f.name} title={title} value={value} limit={1000} change={put} />;
          })
        : null}
      {create || kind === "attributes" || kind === "outbound" ? (
        <Field title={l("subject")} value={a.subject} change={(subject) => change({ subject })} />
      ) : null}
      {create || kind === "outbound" ? (
        <Field title={l("message")} value={a.body} change={(body) => change({ body })} multi limit={10000} />
      ) : null}
      {kind === "ticket" ? (
        <Named
          title={l("assign")}
          value={a.assignee}
          items={account.admins}
          none={l("none")}
          change={(assignee) => change({ assignee })}
        />
      ) : null}
      {kind === "ticket" || kind === "changeType" ? (
        <Named
          title={l("ticketState")}
          value={a.stateId}
          items={type?.states ?? []}
          none={l("select")}
          change={(stateId) => change({ stateId })}
        />
      ) : null}
      <Button
        wide
        wrap
        label={l("review")}
        variant="primary"
        disabled={disabled || busy || control.busy || !canReview(kind, a, now, type) || (kind === "merge" && !checked)}
        onPress={() => void run(() => control.prepare([item.query], operation(kind, a)))}
      />
      <Notice>{error}</Notice>
    </Stack>
  );
}

function Compare({ queue, target }: { queue: Queue; target: Target }) {
  const h = useComparedHistory(queue, target);
  const { l, time, message } = useLabels();
  if (h.isError) return <Notice>{message(h.error)}</Notice>;
  if (!h.data) return <Body>{l("loading")}</Body>;
  return (
    <Stack>
      <Body>{join(h.data.pages[0]?.details?.title, target.externalId)}</Body>
      {h.data.pages
        .flatMap((p) => p.parts)
        .map((v) => (
          <Body key={v.type + v.id}>{join(v.author, time(v.at), v.redacted ? l("redacted") : v.body || v.type)}</Body>
        ))}
      {h.hasNextPage ? <More loading={h.isFetchingNextPage} load={() => h.fetchNextPage()} /> : null}
    </Stack>
  );
}
function People({
  people,
  pick,
  exclude = [],
}: {
  people: ReturnType<typeof usePeople>;
  pick: (v: (typeof people.items)[number]) => void;
  exclude?: string[];
}) {
  const { l, message } = useLabels();
  const list = people.items.filter((v) => !exclude.includes(v.id));
  return (
    <>
      <Field title={l("findContact")} value={people.text} change={people.set} limit={180} />
      <Notice>
        {people.error
          ? message(people.error)
          : people.pending
            ? l("loading")
            : people.text.trim().length >= 2 && !list.length
              ? l("noPerson")
              : ""}
      </Notice>
      {list.map((v) => (
        <Button wrap key={v.id} variant="secondary" label={personName(v)} onPress={() => pick(v)} />
      ))}
    </>
  );
}
function Addresses({
  queue,
  a,
  change,
  emailOnly,
}: {
  queue: Queue;
  a: ActionForm;
  change: FormChange;
  emailOnly?: boolean;
}) {
  const { l, message } = useLabels();
  const copies = a.channel === "email" && hasRight(queue.account.policy, "copies");
  const people = usePeople(queue, copies);
  const [mode, choose] = useState<"cc" | "bcc">("cc");
  const email = hasRight(queue.account.policy, "startEmail") && (queue.account.dataFields?.includes("email") ?? true);
  const list = recipientChoices(a, people.items);
  return (
    <>
      {!emailOnly && (
        <Pick
          title={l("channel")}
          values={email ? ["email", "in_app"] : ["in_app"]}
          value={a.channel}
          display={(v) => (v === "email" ? l("email") : "Messenger")}
          change={(channel) => change({ channel, cc: [], bcc: [] })}
        />
      )}
      {copies ? (
        <>
          {(["cc", "bcc"] as const).flatMap((k) =>
            a[k].map((v) => (
              <Button
                wrap
                key={v.id}
                variant="secondary"
                label={join(l(k === "cc" ? "carbon" : "blind"), personName(v), l("remove"))}
                onPress={() => change({ [k]: a[k].filter((x) => x.id !== v.id) })}
              />
            )),
          )}
          <Pick
            title={l("copies")}
            values={["cc", "bcc"] as const}
            value={mode}
            display={(v) => l(v === "cc" ? "carbon" : "blind")}
            change={choose}
          />
          <Field title={l("findContact")} value={people.text} change={people.set} limit={180} />
          <Notice>
            {people.error
              ? message(people.error)
              : people.pending
                ? l("loading")
                : people.text.trim().length >= 2 && !list.length
                  ? l("noPerson")
                  : ""}
          </Notice>
          {list.map((p) => (
            <Button
              wrap
              key={p.id}
              variant="secondary"
              label={personName(p)}
              disabled={a[mode].length >= 5}
              onPress={() => {
                change({ [mode]: [...a[mode], p] });
                people.set("");
              }}
            />
          ))}
        </>
      ) : null}
    </>
  );
}
export function NewMessage({
  queue,
  review,
  cancel,
  copiedText,
}: {
  queue: Queue;
  review: ReviewControl;
  cancel: () => void;
  copiedText?: string;
}) {
  const { l } = useLabels();
  const { contact, choose, people, a, change, enabled, intent, marks, write } = useNewMessage(queue, copiedText);
  const value = { text: a.body, marks };
  const writing = useWriting(value, write, true);
  const { error, busy, run } = useAction();
  const leave = (onConfirm: () => void) => {
    if (!a.subject.trim() && !a.body.trim()) return onConfirm();
    confirmAction({ title: l("discardMessage"), action: l("discard"), cancel: l("keepEditing"), onConfirm });
  };
  useStepBack(
    () => {
      if (review.writing) return;
      if (writing.open) return writing.toggle(false);
      if (review.batch || review.busy) return review.cancel();
      leave(cancel);
    },
    (repeat) => {
      if (!review.writing) leave(repeat);
    },
  );
  if (review.batch || review.busy) return null;
  return (
    <Stack>
      {copiedText ? <Notice>{l("copiedEmail")}</Notice> : null}
      <Body>{join(l("actualSender"), queue.account.sender)}</Body>
      {contact ? (
        <>
          <Button wrap variant="secondary" label={join(personName(contact), l("remove"))} onPress={() => choose()} />
          <Addresses queue={queue} a={a} change={change} emailOnly={!!copiedText} />
        </>
      ) : (
        <People people={people} pick={choose} />
      )}
      <Field title={l("subject")} value={a.subject} change={(subject) => change({ subject })} limit={180} />
      <LabeledInput
        label={l("messageBody")}
        value={a.body}
        onChangeText={(body) => change({ body })}
        onSelectRange={writing.select}
        multiline
        maxLength={25000}
      />
      <Formatting w={writing} value={value} />
      <Button
        wide
        wrap
        variant="primary"
        label={l("review")}
        loading={busy}
        disabled={
          !enabled || queue.failed || review.busy || !contact || review.results.some((r) => r.state === "uncertain")
        }
        onPress={() =>
          void run(async () => {
            if (contact) await review.prepare([contact], intent());
          })
        }
      />
      <Button centered wrap label={l("cancel")} variant="text" onPress={() => leave(cancel)} />
      <Notice>{error}</Notice>
    </Stack>
  );
}
