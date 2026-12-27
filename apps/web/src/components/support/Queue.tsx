import { newClientId } from "@agenteschat/client";
import type { Queue, ReviewControl } from "@agenteschat/client/lib/support-desk";
import {
  type Filters,
  type Preference,
  sorts,
  states,
  type Target,
  views,
  type Workload,
} from "@agenteschat/client/lib/support-types";
import { Button, Checkbox, Input } from "@agenteschat/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { LoadingList } from "@/components/Loading";
import {
  Alert,
  Bar,
  Check,
  Choice,
  choiceOf,
  Line,
  Modal,
  named,
  options,
  Stack,
  useAction,
  useLabels,
} from "./common";

export function Navigation({ queue: q, report, done }: { queue: Queue; report: () => void; done?: () => void }) {
  const { l } = useLabels();
  const { filters: f, account } = q;
  const [edit, choose] = useState<Extract<Preference, { kind: "view" }> | null>();
  const pick = (v: Partial<Filters>) => {
    q.update({ team: undefined, admin: undefined, ...v });
    done?.();
  };
  const list = views.filter((k) => k !== "tickets" || account.policy?.grants.includes("tickets"));
  return (
    <div className="sd-nav-scroll">
      <h2>{l("inboxes")}</h2>
      {list.map((v) => (
        <Button
          key={v}
          block
          variant={v === f.view && !f.team && !f.admin ? "well" : "ghost"}
          size="sm"
          aria-pressed={f.view === v && !f.team && !f.admin}
          onClick={() => pick({ view: v })}
        >
          {l(v)}
        </Button>
      ))}
      {account.teams.length > 0 && <h2>{l("teams")}</h2>}
      {account.teams.map((t) => (
        <Button
          key={t.id}
          block
          size="sm"
          variant="ghost"
          aria-pressed={f.team === "team:" + t.id}
          onClick={() => pick({ team: "team:" + t.id, view: "all" })}
        >
          {t.name || t.id}
        </Button>
      ))}
      {!!account.admins.length && (
        <Choice
          label={l("members")}
          value={f.admin ?? ""}
          items={[choiceOf(l("all")), ...named(account.admins)]}
          change={(v) => pick({ admin: v || undefined, view: "all" })}
        />
      )}
      <h2>{l("views")}</h2>
      {q.views
        .slice()
        .sort((a, b) => Number(b.data.favorite) - Number(a.data.favorite))
        .map((v) => (
          <Bar key={v.owner + ":" + v.key}>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                q.update(v.data.filters, true);
                done?.();
              }}
            >
              {v.data.favorite ? "★ " : ""}
              {v.data.name}
            </Button>
            {v.owner === q.userId && (
              <Button size="sm" variant="link" onClick={() => choose(v)}>
                {l("edit")}
              </Button>
            )}
          </Bar>
        ))}
      <Button size="sm" variant="quiet" onClick={() => choose(null)}>
        {l("saveView")}
      </Button>
      <Button size="sm" variant="ghost" onClick={report}>
        {l("workload")}
      </Button>
      {edit !== undefined && <ViewEditor queue={q} value={edit} close={() => choose(undefined)} />}
    </div>
  );
}
function ViewEditor({
  queue: q,
  value,
  close,
}: {
  queue: Queue;
  value: Extract<Preference, { kind: "view" }> | null;
  close: () => void;
}) {
  const { l } = useLabels();
  const [name, rename] = useState(value?.data.name ?? "");
  const [favorite, fav] = useState(value?.data.favorite ?? false);
  const [shared, share] = useState(value?.shared ?? false);
  const { run, busy, error } = useAction();
  const filters = value?.data.filters ?? q.filters;
  return (
    <Modal
      small
      title={l("saveView")}
      close={close}
      actions={
        <Button
          variant="primary"
          loading={busy}
          disabled={!name.trim()}
          onClick={() =>
            void run(async () => {
              await q.save({
                kind: "view",
                key: value?.key ?? newClientId(),
                shared,
                data: { name, favorite, filters },
              });
              close();
            })
          }
        >
          {l("save")}
        </Button>
      }
    >
      <Line label={l("name")} value={name} change={rename} limit={180} />
      <Check title={l("favorite")} checked={favorite} change={fav} />
      {q.account.policy?.grants.includes("share") && <Check title={l("sharedView")} checked={shared} change={share} />}
      {shared && (
        <span className="sd-warning">
          {l("sharedView")} ·{" "}
          {Object.values(filters)
            .filter((v) => typeof v === "string")
            .join(" · ")}
        </span>
      )}
      {value && (
        <Button
          variant="danger"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await q.save({ kind: "removeView", key: value.key });
              close();
            })
          }
        >
          {l("remove")}
        </Button>
      )}
      <Alert value={error} />
    </Modal>
  );
}
function FilterPanel({ queue: q, close }: { queue: Queue; close: () => void }) {
  const { l } = useLabels();
  const [f, apply] = useState(q.filters);
  const field = (key: keyof Filters, value: string | boolean | undefined) =>
    apply((old) => ({ ...old, [key]: value || undefined }));
  return (
    <Modal
      title={l("filters")}
      close={close}
      actions={
        <Button
          variant="primary"
          onClick={() => {
            q.update(f, true);
            close();
          }}
        >
          {l("apply")}
        </Button>
      }
    >
      <Choice
        label={l("teams")}
        value={f.team ?? ""}
        items={[choiceOf(l("all")), ...q.account.teams.map((t) => ({ value: "team:" + t.id, label: t.name ?? t.id }))]}
        change={(v) => field("team", v)}
      />
      <Choice
        label={l("members")}
        value={f.admin ?? ""}
        items={[choiceOf(l("all")), ...named(q.account.admins)]}
        change={(v) => field("admin", v)}
      />
      {(["channel", "tag", ...(f.view === "tickets" ? ["ticketState" as const] : [])] as const).map((key) => (
        <Line key={key} label={l(key)} value={f[key] ?? ""} change={(v) => field(key, v)} />
      ))}
      <Choice
        label={l("priority")}
        value={f.priority ?? ""}
        items={[
          choiceOf(l("all")),
          ...["urgent", "high", "medium", "low", "none"].map((value) => ({ value, label: value })),
        ]}
        change={(v) => field("priority", v)}
      />
      <Choice
        label={l("sla")}
        value={f.sla ?? ""}
        items={[
          choiceOf(l("all")),
          ...["hit", "missed", "active", "overdue", "canceled"].map((value) => ({ value, label: value })),
        ]}
        change={(v) => field("sla", v)}
      />
      {(["after", "before"] as const).map((key) => (
        <Line
          key={key}
          label={l(key === "after" ? "from" : "until")}
          type="date"
          value={f[key]?.slice(0, 10) ?? ""}
          change={(v) =>
            field(key, v ? new Date(v + (key === "after" ? "T00:00:00Z" : "T23:59:59Z")).toISOString() : undefined)
          }
        />
      ))}
      <Check title={l("unread")} checked={!!f.unread} change={(v) => field("unread", v)} />
      <Check title={l("attachment")} checked={!!f.attachments} change={(v) => field("attachments", v)} />
      <Button
        onClick={() => {
          q.update({}, true);
          close();
        }}
      >
        {l("reset")}
      </Button>
    </Modal>
  );
}
export function Cases({
  queue: q,
  open,
  menu,
  selected,
  searchFocus,
  bulk,
}: {
  queue: Queue;
  open: (row: Target) => void;
  menu: () => void;
  selected?: string;
  searchFocus: number;
  bulk: ReviewControl;
}) {
  const { l, time, show, message } = useLabels();
  const { filters: f, query, account } = q;
  const input = useRef<HTMLInputElement>(null);
  const [term, search] = useState(f.query ?? "");
  const [filters, display] = useState(false);
  const { error, run } = useAction();
  const multi =
    !!account.canWrite && !!account.policy?.grants.includes("bulk") && !!account.policy?.grants.includes("triage");
  const update = q.update;
  useEffect(() => {
    search(f.query ?? "");
  }, [f.query]);
  useEffect(() => {
    if (term === (f.query ?? "")) return;
    const timer = setTimeout(() => update({ query: term || undefined }), 320);
    return () => clearTimeout(timer);
  }, [term, f.query, update]);
  useEffect(() => {
    if (searchFocus) input.current?.focus();
  }, [searchFocus]);
  const fail = query.isError ? message(query.error) : error;
  return (
    <>
      <div className="sd-tools">
        <Bar>
          <Button size="sm" icon="inbox" onClick={menu}>
            {l(f.view)}
          </Button>
          <Button size="sm" variant="ghost" icon="sliders" onClick={() => display(true)}>
            {l("filters")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void run(() => q.changeLayout({ ...q.layout, nav: !q.layout.nav }))}
          >
            {l(q.layout.nav ? "collapse" : "expand")}
          </Button>
        </Bar>
        <Input
          ref={input}
          aria-label={l("search")}
          type="search"
          placeholder={l("search")}
          value={term}
          maxLength={250}
          onChange={(e) => search(e.target.value)}
        />
        <div className="sd-sort">
          <Choice
            label={l("state")}
            value={f.state}
            items={options(states, l)}
            change={(v) => q.update({ state: v as Filters["state"] })}
          />
          <Choice
            label={l("order")}
            value={f.sort}
            items={sorts.map((value) => ({
              value,
              label: l(
                value === "reply"
                  ? "replyTime"
                  : value === "waiting"
                    ? "waitTime"
                    : value === "snooze"
                      ? "snoozeTime"
                      : value,
              ),
            }))}
            change={(v) => q.update({ sort: v as Filters["sort"] })}
          />
          <Button
            size="sm"
            variant="ghost"
            aria-label={l(f.ascending ? "desc" : "asc")}
            onClick={() => q.update({ ascending: !f.ascending })}
          >
            {f.ascending ? "↑" : "↓"}
          </Button>
        </div>
        {q.stale && !query.isPending && <span className="sd-warning">{l("stale")}</span>}
        {!account.complete && <small>{l("incomplete")}</small>}
        {q.asOf && (
          <small>
            {l("latest")} · {time(q.asOf)}
          </small>
        )}
        {q.selection.length > 0 && (
          <Bar>
            <strong>
              {q.selection.length} {l("chose")}
            </strong>
            <Button size="sm" onClick={q.clear}>
              {l("clear")}
            </Button>
            {(["close", "open"] as const).map((kind) => (
              <Button
                size="sm"
                key={kind}
                disabled={bulk.busy}
                onClick={() => void run(() => bulk.prepare(q.selection, { kind }))}
              >
                {l(kind === "close" ? "close" : "reopen")}
              </Button>
            ))}
            <Choice
              label={l("assign")}
              items={[choiceOf(l("select")), { value: "0", label: l("unassigned") }, ...named(account.admins)]}
              value=""
              change={(id) => {
                if (id) void run(() => bulk.prepare(q.selection, { kind: "assign", type: "admin", id }));
              }}
            />
          </Bar>
        )}
        <Alert value={fail} />
      </div>
      <section className="sd-cases" aria-label={l("queue")}>
        {query.isPending && <LoadingList />}
        {!query.isPending && q.rows.length === 0 && <p>{l("noResults")}</p>}
        {q.rows.map((row) => {
          const key = row.externalId;
          const admin = account.admins.find((a) => a.id === row.admin);
          return (
            <div className="sd-case" key={key} data-current={selected === key} data-unread={row.unread}>
              {multi && row.kind === "conversation" && (
                <Checkbox
                  aria-label={l("select") + " " + row.title}
                  checked={q.selection.some((i) => i.externalId === key)}
                  onCheckedChange={() => q.toggle(row)}
                />
              )}
              <Button
                variant="bare"
                className="sd-case-pick"
                aria-current={selected === key ? "true" : undefined}
                onClick={() => open(row)}
              >
                <span className="sd-case-meta">
                  {row.favorite ? "★ " : ""}
                  {row.unread ? "● " : ""}
                  {row.customer || row.ticket?.category || row.channel} · {time(row.updated)}
                </span>
                <strong>{row.title || key}</strong>
                <span className="sd-preview">{row.preview}</span>
                <span className="sd-case-meta">
                  {admin?.name || l("unassigned")} · {show(row.state)}
                  {row.priority === "urgent" ? " · " + l("priority") : ""}
                  {row.ai ? " · AI" : ""}
                  {row.slaDueAt ? " · " + time(row.slaDueAt) : row.sla ? " · " + row.sla : ""}
                  {row.attachments ? " · " + l("files") : ""}
                </span>
              </Button>
            </div>
          );
        })}
        {query.hasNextPage && (
          <Button loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
            {l("more")}
          </Button>
        )}
      </section>
      {filters && <FilterPanel queue={q} close={() => display(false)} />}
    </>
  );
}
export function Performance({ queue: q }: { queue: Queue }) {
  const { l, time, message } = useLabels();
  const data = useQuery({
    queryKey: [...q.identity, "workload"],
    queryFn: ({ signal }) => q.api.get<Workload>("workload", undefined, signal),
    retry: false,
    gcTime: 0,
  });
  return (
    <Stack>
      <small>
        {l("latest")} · {time(data.data?.asOf)}
      </small>
      {data.isError && <Alert value={message(data.error)} />}
      {data.isPending ? <LoadingList /> : !data.data?.rows.length && <p>{l("empty")}</p>}
      {data.data?.rows.map((r) => (
        <div key={r.team + ":" + r.admin} className="sd-card">
          <strong>
            {q.account.teams.find((t) => "team:" + t.id === r.team)?.name ?? r.team} ·{" "}
            {q.account.admins.find((a) => a.id === r.admin)?.name ?? l("unassigned")}
          </strong>
          <p>
            {l("active")} {r.active} / {r.count} · {l("overdue")} {r.overdue}
          </p>
          <p>
            {l("medianReply")} {r.medianReply == null ? l("noTime") : Math.round(r.medianReply) + " s"} ·{" "}
            {l("medianClose")} {r.medianClose == null ? l("noTime") : Math.round(r.medianClose) + " s"}
          </p>
        </div>
      ))}
    </Stack>
  );
}
