import { actionForm, allowedActions, canReview, type Kind, operation } from "@agenteschat/client/lib/support-actions";
import { type OpenCase, type ReviewControl, useCaseRead } from "@agenteschat/client/lib/support-desk";
import type { Details, Lookup, Resource } from "@agenteschat/client/lib/support-types";
import { useState } from "react";
import { Button } from "@/ui";
import { useNow } from "../shared/hooks";
import { Check, Field, Named, Notice, Pick, Stack, useAction, useLabels } from "./common";

export function Actions({ item, control, disabled }: { item: OpenCase; control: ReviewControl; disabled: boolean }) {
  const { l } = useLabels();
  const d = item.details;
  const [choice, choose] = useState<Kind>();
  if (!d) return null;
  const list = allowedActions(item.queue.account, d);
  const kind = choice && list.includes(choice) ? choice : list[0];
  if (!kind) return <Notice>{l("readOnly")}</Notice>;
  return (
    <Stack>
      <Pick title={l("actions")} values={list} value={kind} change={choose} />
      <Edit key={kind} item={item} control={control} kind={kind} data={d} disabled={disabled} />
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
  const [a, set] = useState(() => actionForm(data));
  const change = (patch: Partial<typeof a>) => set((v) => ({ ...v, ...patch }));
  const account = item.queue.account;
  const create = kind === "create" || kind === "convert";
  const load = kind === "tag" || kind === "ticket" || create;
  const r = useCaseRead<Lookup<Resource[]>>(
    item,
    "resources",
    { source: kind === "tag" ? "tags" : "types", query: "" },
    load,
  );
  const list = !r.isError && r.data?.state === "ready" ? r.data.value : [];
  const type = list.find((t) => t.id === a.ticketId);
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
      {kind === "snooze" ? (
        <>
          <Field title={l("until")} value={a.date} change={(date) => change({ date })} />
          <Button
            variant="secondary"
            label={new Date(now + 3600000).toLocaleString()}
            onPress={() => change({ date: new Date(now + 3600000).toISOString() })}
          />
        </>
      ) : null}
      {kind === "tag" ? (
        <Named title={l("tag")} value={a.id} items={list} none={l("select")} change={(id) => change({ id })} />
      ) : null}
      {kind === "link" ? <Field title={l("ticket")} value={a.id} change={(id) => change({ id })} /> : null}
      {kind === "link" || kind === "tag" ? (
        <Check title={l("remove")} value={a.remove} change={(remove) => change({ remove })} />
      ) : null}
      {kind === "outbound" || kind === "contact" ? (
        <Pick title={l("contact")} values={data.contacts} value={a.contact} change={(contact) => change({ contact })} />
      ) : null}
      {kind === "contact" ? (
        <>
          <Field title={l("name")} value={a.name} change={(name) => change({ name })} />
          <Field title={l("email")} value={a.email} change={(email) => change({ email })} />
          <Field title={l("phone")} value={a.phone} change={(phone) => change({ phone })} />
        </>
      ) : null}
      {kind === "ticket" || kind === "contact" || kind === "attributes" ? (
        <>
          <Field title={l("key")} value={a.key} change={(key) => change({ key })} />
          <Field title={l("value")} value={a.value} change={(value) => change({ value })} />
        </>
      ) : null}
      {kind === "outbound" ? (
        <Pick
          title={l("channel")}
          values={["email", "in_app"]}
          value={a.channel}
          change={(channel) => change({ channel })}
        />
      ) : null}
      {create ? (
        <>
          <Named
            title={l("tickets")}
            value={a.ticketId}
            none={l("select")}
            items={list.map((v) => ({ id: v.id, name: [v.name, v.category].filter(Boolean).join(" · ") }))}
            change={(ticketId) => change({ ticketId, attributes: {} })}
          />
          {type?.fields
            ?.filter((f) => !f.name.startsWith("_default_"))
            .map((f) => {
              const title = f.name + (f.required ? " *" : "");
              const put = (v: boolean | number | string) => change({ attributes: { ...a.attributes, [f.name]: v } });
              const value = String(a.attributes[f.name] ?? "");
              return f.type === "boolean" ? (
                <Pick
                  key={f.name}
                  title={title}
                  values={["", "true", "false"]}
                  value={value}
                  display={(v) => l(!v ? "select" : v === "true" ? "yes" : "no")}
                  change={(v) => put(v ? v === "true" : "")}
                />
              ) : (
                <Field
                  key={f.name}
                  title={title}
                  value={value}
                  change={(v) => put(f.type === "number" && v ? Number(v) : v)}
                />
              );
            })}
        </>
      ) : null}
      {create || kind === "attributes" || kind === "outbound" ? (
        <Field title={l("subject")} value={a.subject} change={(subject) => change({ subject })} />
      ) : null}
      {create || kind === "outbound" ? (
        <Field title={l("message")} value={a.body} change={(body) => change({ body })} multi limit={10000} />
      ) : null}
      {kind === "ticket" ? (
        <>
          <Named
            title={l("assign")}
            value={a.assignee}
            items={account.admins}
            none={l("none")}
            change={(assignee) => change({ assignee })}
          />
          {type?.states?.length ? (
            <Named
              title={l("ticketState")}
              value={a.stateId}
              items={type.states}
              none={l("none")}
              change={(stateId) => change({ stateId })}
            />
          ) : (
            <Field title={l("ticketState")} value={a.stateId} change={(stateId) => change({ stateId })} />
          )}
        </>
      ) : null}
      <Button
        label={l("review")}
        variant="primary"
        disabled={disabled || busy || control.busy || !canReview(kind, a, now, type)}
        onPress={() => void run(() => control.prepare([item.query], operation(kind, a)))}
      />
      <Notice>{error}</Notice>
    </Stack>
  );
}
