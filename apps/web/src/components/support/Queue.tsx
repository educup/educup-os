import { newClientId } from "@agenteschat/client";
import type { Queue, ReviewControl } from "@agenteschat/client/lib/support-desk";
import {
  type Filters,
  type Preference,
  sorts,
  states,
  type Target,
  type Workload,
} from "@agenteschat/client/lib/support-types";
import { slaStatus } from "@agenteschat/client/lib/support-words";
import { Avatar, Button, Checkbox, Icon, type IconName, Input, Select, Spinner, useDelayed } from "@agenteschat/ui";
import { useQuery } from "@tanstack/react-query";
import { memo, type Ref, useEffect, useRef, useState } from "react";
import { LoadingList } from "@/components/Loading";
import { useNow } from "@/hooks/useNow";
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

const viewIcons = {
  mine: "person",
  mentions: "at",
  created: "edit",
  all: "inbox",
  unassigned: "audiencePeople",
  favorites: "star",
  tickets: "issues",
  ai: "sparkle",
  human: "hand",
  escalated: "arrowUp",
  waiting: "clock",
  unanswered: "reply",
  priority: "flag",
} as const satisfies Record<Filters["view"], IconName>;
const groups = [
  ["inboxes", ["all", "mine", "unassigned", "mentions", "favorites", "tickets"]],
  ["viewGroup", ["unanswered", "waiting", "priority", "created"]],
  ["automation", ["ai", "human", "escalated"]],
] as const;

export function Navigation({ queue: q, report, done }: { queue: Queue; report: () => void; done?: () => void }) {
  const { l } = useLabels();
  const { filters: f, account } = q;
  const [edit, choose] = useState<Extract<Preference, { kind: "view" }> | null>();
  const pick = (v: Partial<Filters>) => {
    q.update({ team: undefined, admin: undefined, ...v });
    done?.();
  };
  const available = (v: Filters["view"]) =>
    v === "tickets" ? account.policy?.grants.includes("tickets") : v !== "mine" || !!account.policy?.providerAdminId;
  return (
    <div className="sd-nav-scroll">
      {groups.map(([label, items]) => (
        <div className="sd-nav-group" key={label}>
          <h2>{l(label)}</h2>
          {items.filter(available).map((v) => (
            <Button
              key={v}
              variant="bare"
              className="sd-nav-link"
              aria-pressed={f.view === v && !f.team && !f.admin}
              onClick={() => pick({ view: v })}
            >
              <Icon name={viewIcons[v]} size={16} />
              <span>{l(v)}</span>
              {q.counts?.[v] != null && <span className="sd-total">{q.counts[v]}</span>}
            </Button>
          ))}
        </div>
      ))}
      {account.teams.length > 0 && <h2>{l("teams")}</h2>}
      {account.teams.map((t) => (
        <Button
          key={t.id}
          variant="bare"
          className="sd-nav-link"
          aria-pressed={f.team === "team:" + t.id}
          onClick={() => pick({ team: "team:" + t.id, view: "all" })}
        >
          <Icon name="members" size={16} />
          <span>{t.name || t.id}</span>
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
      <Button variant="bare" className="sd-nav-link" onClick={() => choose(null)}>
        <Icon name="plus" size={16} />
        {l("saveView")}
      </Button>
      <Button variant="bare" className="sd-nav-link" onClick={report}>
        <Icon name="chart" size={16} />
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
        label={l("importance")}
        value={f.priority ?? ""}
        items={[choiceOf(l("all")), ...options(["urgent", "high", "medium", "low", "none"], l)]}
        change={(v) => field("priority", v)}
      />
      <Choice
        label={l("slaState")}
        value={f.sla ?? ""}
        items={[
          choiceOf(l("all")),
          ...["hit", "missed", "active", "overdue", "canceled"].map((value) => ({ value, label: slaStatus(l, value) })),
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
// The search input, timers and background requests change independently
// of the rows. Only rebuild a row whose content or selection changed.
const CaseRow = memo(function CaseRow({
  row,
  current,
  checked,
  operator,
  showState,
  now,
  open,
  toggle,
}: {
  row: Queue["rows"][number];
  current?: Ref<HTMLButtonElement>;
  checked?: boolean;
  operator?: string | null;
  showState: boolean;
  now: number;
  open: (row: Target) => void;
  toggle: Queue["toggle"];
}) {
  const key = row.externalId;
  const { l, time, shortTime, show } = useLabels();
  const name = row.customer || row.ticket?.category || row.title || row.channel || key;
  const priority = row.priority === "urgent" || row.priority === "high";
  const summary = row.title && row.title !== name && row.title !== row.preview ? row.title : row.preview;
  return (
    <div className="sd-case" data-current={!!current} data-unread={row.unread}>
      {checked !== undefined && (
        <span className="sd-pick-check">
          <Checkbox aria-label={l("select") + " " + row.title} checked={checked} onCheckedChange={() => toggle(row)} />
        </span>
      )}
      <Button
        variant="bare"
        ref={current}
        className="sd-case-pick"
        aria-current={current ? "true" : undefined}
        onClick={() => open(row)}
      >
        <span className="sd-face" aria-hidden="true">
          <Avatar name={name} size="md" />
          <span className="sd-channel">
            <Icon name={row.kind === "ticket" ? "issues" : row.channel === "email" ? "mail" : "message"} size={14} />
          </span>
        </span>
        <span className="sd-case-copy">
          <span className="sd-case-line">
            <strong className="sd-clamp">{name}</strong>
            {row.favorite && <Icon name="star" size={14} />}
            <span className="sd-case-time">
              {row.unread && <span className="sd-dot" aria-label={l("unread")} role="img" />}
              <time title={time(row.updated)} dateTime={new Date(row.updated * 1000).toISOString()}>
                {shortTime(row.updated)}
              </time>
            </span>
          </span>
          {(summary || row.preview) && (
            <span className="sd-preview sd-clamp" title={row.preview}>
              {summary}
              {row.preview && row.preview !== summary ? " · " + row.preview : ""}
            </span>
          )}
          <span className="sd-case-meta">
            {priority && (
              <span className="sd-warning" title={l("priority")}>
                <Icon name="flag" size={14} />
              </span>
            )}
            {row.ai && (
              <span title={l("ai")}>
                <Icon name="sparkle" size={14} />
              </span>
            )}
            {row.attachments && (
              <span title={l("files")}>
                <Icon name="attach" size={14} />
              </span>
            )}
            <span className="sd-clamp">
              {operator || l("unassigned")}
              {row.ticket ? " · " + row.ticket.state : showState ? " · " + show(row.state) : ""}
            </span>
            {row.slaDueAt && (
              <span className="sd-clamp sd-warning" title={l("sla") + " · " + time(row.slaDueAt)}>
                {Date.parse(row.slaDueAt) < now ? l("overdue") : shortTime(Date.parse(row.slaDueAt) / 1000)}
              </span>
            )}
          </span>
        </span>
      </Button>
    </div>
  );
});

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
  const { l, time, shortTime, message } = useLabels();
  const now = useNow(60_000);
  const { filters: f, query, account } = q;
  const refreshing = useDelayed(query.isRefetching && !query.isFetchingNextPage);
  const input = useRef<HTMLInputElement>(null);
  const current = useRef<HTMLButtonElement>(null);
  const listed = q.rows.some((r) => r.externalId === selected);
  useEffect(() => {
    if (selected && listed) current.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected, listed]);
  const [term, search] = useState(f.query ?? "");
  const [filters, display] = useState(false);
  const { error, run } = useAction();
  const multi =
    !q.failed &&
    account.canWrite &&
    !account.conversationActionsOnly &&
    !!account.policy?.grants.includes("bulk") &&
    !!account.policy?.grants.includes("triage");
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
  const active = Object.entries(f).filter(
    ([k, v]) => !["state", "view", "sort", "ascending", "query"].includes(k) && !!v,
  ).length;
  const queueName =
    account.teams.find((t) => "team:" + t.id === f.team)?.name ||
    account.admins.find((a) => a.id === f.admin)?.name ||
    l(f.view);
  const count = !active && !term ? q.counts?.[f.view] : undefined;
  return (
    <>
      <div className="sd-tools sd-queue-head">
        <div className="sd-queue-line">
          <Button
            className="sd-nav-toggle"
            size="sm"
            variant="ghost"
            icon="sidebar"
            iconOnly
            title={l(q.layout.nav ? "collapse" : "expand")}
            aria-label={l(q.layout.nav ? "collapse" : "expand")}
            onClick={() => void run(() => q.changeLayout({ ...q.layout, nav: !q.layout.nav }))}
          />
          <Button className="sd-queue-title" variant="bare" onClick={menu}>
            <Icon name={viewIcons[f.view]} size={16} />
            <strong>{queueName}</strong>
            {count != null && <span className="sd-total">{count}</span>}
            <Icon name="chevronDown" size={14} />
          </Button>
          <Button
            size="sm"
            variant={active ? "well" : "ghost"}
            icon="filter"
            iconOnly={!active}
            aria-label={l("filters")}
            title={l("filters")}
            onClick={() => display(true)}
          >
            {active || null}
          </Button>
        </div>
        <Input
          ref={input}
          size="sm"
          aria-label={l("search")}
          type="search"
          placeholder={l("search")}
          value={term}
          maxLength={250}
          onChange={(e) => search(e.target.value)}
        />
        <div className="sd-sort">
          {f.view !== "tickets" && (
            <Select
              size="sm"
              aria-label={l("state")}
              value={f.state}
              options={options(states, l)}
              onValueChange={(v) => q.update({ state: v as Filters["state"] })}
            />
          )}
          <Select
            size="sm"
            aria-label={l("order")}
            value={f.sort}
            options={sorts.map((value) => ({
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
            onValueChange={(v) => q.update({ sort: v as Filters["sort"] })}
          />
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            icon={f.ascending ? "sortAsc" : "sortDesc"}
            aria-label={l(f.ascending ? "desc" : "asc")}
            title={l(f.ascending ? "desc" : "asc")}
            onClick={() => q.update({ ascending: !f.ascending })}
          />
        </div>
        {q.stale && !query.isPending && <span className="sd-warning">{l("stale")}</span>}
        {!account.complete && <small>{l("incomplete")}</small>}
        {!q.failed && q.selection.length > 0 && (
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
      <section
        className="sd-cases"
        aria-busy={query.isFetching}
        data-selecting={q.selection.length > 0}
        aria-label={l("queue")}
      >
        {query.isPending && <LoadingList />}
        {query.isSuccess && q.rows.length === 0 && <p>{l("noResults")}</p>}
        {q.rows.map((row) => (
          <CaseRow
            key={row.externalId}
            row={row}
            current={selected === row.externalId ? current : undefined}
            checked={
              multi && row.kind === "conversation"
                ? q.selection.some((i) => i.externalId === row.externalId)
                : undefined
            }
            operator={account.admins.find((a) => a.id === row.admin)?.name}
            showState={f.state === "all"}
            now={row.slaDueAt ? now : 0}
            open={open}
            toggle={q.toggle}
          />
        ))}
        {query.hasNextPage && (
          <Button loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
            {l("more")}
          </Button>
        )}
      </section>
      {q.asOf && (
        <div className="sd-sync ac-iconline">
          {refreshing ? <Spinner size={14} /> : <Icon name="refresh" size={14} />}
          <span title={time(q.asOf)}>
            {l("latest")} · {shortTime(Date.parse(q.asOf) / 1000)}
          </span>
        </div>
      )}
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
