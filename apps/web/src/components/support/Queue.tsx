import { composeNew, dayBound, localDate, snoozeChoices } from "@agenteschat/client/lib/support-actions";
import { type Queue, type ReviewControl, useBulkTags, useFilterChoices } from "@agenteschat/client/lib/support-desk";
import { canLookBack } from "@agenteschat/client/lib/support-history";
import { nextDeadline } from "@agenteschat/client/lib/support-presentation";
import { useRoster } from "@agenteschat/client/lib/support-service";
import { type Filters, states, type Target } from "@agenteschat/client/lib/support-types";
import { localZone, responseFilters, slaStatus } from "@agenteschat/client/lib/support-words";
import {
  Avatar,
  Button,
  Checkbox,
  CloseButton,
  Icon,
  Input,
  Menu,
  MenuRadioGroup,
  Segmented,
  Spinner,
  useDelayed,
} from "@agenteschat/ui";
import { hasRight } from "@agenteschat/ui/support-access";
import { memo, type Ref, useEffect, useRef, useState } from "react";
import { LoadingList } from "@/components/Loading";
import { useDrawnInTurn } from "@/hooks/useDrawnInTurn";
import { useNow } from "@/hooks/useNow";
import {
  Alert,
  Bar,
  Check,
  Choice,
  choiceOf,
  Highlight,
  Line,
  Modal,
  More,
  named,
  options,
  useAction,
  useLabels,
} from "./common";
import { Older } from "./HistoryTools";
import { NewConversation } from "./Recipients";

import { viewIcons } from "./views";

function FilterPanel({ queue: q, close }: { queue: Queue; close: () => void }) {
  const { l, message } = useLabels();
  const [f, apply] = useState(q.filters);
  const c = useFilterChoices(q, f);
  const invalid = !!(f.after && f.before && Date.parse(f.after) > Date.parse(f.before));
  const columns = f.columns ?? [];
  const next = (patch: Partial<Filters>) => apply((old) => ({ ...old, ...patch }));
  const columnsOf = (keys: string[]) => next({ columns: keys.length ? keys : undefined });
  const field = (key: keyof Filters, value: string | boolean | undefined) =>
    apply((old) => ({ ...old, [key]: value || undefined }));
  return (
    <Modal
      title={l("filters")}
      close={close}
      actions={
        <Button
          variant="primary"
          disabled={invalid}
          onClick={() => {
            q.update(f, true);
            close();
          }}
        >
          {l("apply")}
        </Button>
      }
    >
      <div className="sd-filter-head">
        <strong>{l("conversation")}</strong>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            q.update({}, true);
            close();
          }}
        >
          {l("reset")}
        </Button>
      </div>
      {c.choices.isPending && <small>{l("loading")}</small>}
      {c.choices.isError && <Alert value={message(c.choices.error)} />}
      <div className="sd-pair">
        <Choice
          label={l("teams")}
          value={f.team ?? ""}
          items={[
            choiceOf(l("all")),
            ...q.account.teams.map((t) => ({ value: "team:" + t.id, label: t.name ?? t.id })),
          ]}
          change={(v) => field("team", v)}
        />
        <Choice
          label={l("members")}
          value={f.admin ?? ""}
          items={[choiceOf(l("allMembers")), ...named(q.account.admins)]}
          change={(v) => field("admin", v)}
        />
        <Choice
          label={l("searchIn")}
          value={f.in ?? ""}
          items={[
            choiceOf(l("searchEverywhere")),
            ...c.scopes.map((value) => ({
              value,
              label: l(
                value === "messages"
                  ? "transcript"
                  : value === "contacts"
                    ? "contacts"
                    : value === "metadata"
                      ? "searchMeta"
                      : "notes",
              ),
            })),
          ]}
          change={(v) => field("in", v)}
        />
        <Choice
          label={l("channel")}
          value={f.channel ?? ""}
          items={[choiceOf(l("allChannels")), ...named(c.channels)]}
          change={(v) => field("channel", v)}
        />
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
            choiceOf(l("allStates")),
            ...["hit", "missed", "active", "overdue", "canceled"].map((value) => ({
              value,
              label: slaStatus(l, value),
            })),
          ]}
          change={(v) => field("sla", v)}
        />
        {f.view !== "tickets" &&
          responseFilters(l).map((c) => (
            <Choice
              key={c.key}
              label={c.title}
              value={f[c.key] ?? ""}
              items={c.items}
              change={(value) => field(c.key, value)}
            />
          ))}
      </div>
      {f.view === "tickets" && (
        <Line label={l("ticketState")} value={f.ticketState ?? ""} change={(v) => field("ticketState", v)} />
      )}
      <div className="sd-pair">
        <Check title={l("unread")} checked={!!f.unread} change={(v) => field("unread", v)} />
        <Check title={l("attachment")} checked={!!f.attachments} change={(v) => field("attachments", v)} />
      </div>
      <section className="sd-filter-group">
        <strong>{l("date")}</strong>
        <Choice
          label={l("filterDate")}
          value={f.dateField ?? "activity"}
          items={options(["activity", "start", "lastReply", "lastCustomer"], l)}
          change={(v) => field("dateField", v === "activity" ? undefined : v)}
        />
        <div className="sd-pair">
          {(["after", "before"] as const).map((key) => (
            <Line
              key={key}
              label={l(key === "after" ? "from" : "until")}
              type="date"
              value={f[key] ? localDate(Date.parse(f[key])).slice(0, 10) : ""}
              change={(v) => field(key, dayBound(v, key === "before"))}
            />
          ))}
        </div>
        {invalid && <Alert value={l("invalidDateRange")} />}
        <small>{l("formatLocal")}</small>
      </section>
      <section className="sd-filter-group">
        <strong>{l("tags")}</strong>
        {f.tag && (
          <Button size="sm" onClick={() => field("tag", undefined)}>
            {l("clearTags")} · {c.tags.find((t) => t.id === f.tag)?.name ?? f.tag}
          </Button>
        )}
        <div className="sd-pair">
          <Line label={l("filterTag")} type="search" value={c.term} change={c.search} limit={240} />
          <Choice
            label={l("tagAdd")}
            value=""
            items={[choiceOf(l("select")), ...named(c.available)]}
            disabled={c.selected.length >= 20}
            change={(v) => {
              if (v) next(c.addTag(v));
            }}
          />
        </div>
        {!!c.selected.length && (
          <Bar>
            {c.selected.map((id) => (
              <Button key={id} size="sm" icon="close" onClick={() => next(c.removeTag(id))}>
                {c.tags.find((t) => t.id === id)?.name ?? id}
              </Button>
            ))}
          </Bar>
        )}
        {c.selected.length > 1 && (
          <Check
            title={l("matchAllTags")}
            checked={f.matchTags === "all"}
            change={(v) => field("matchTags", v ? "all" : undefined)}
          />
        )}
      </section>
      <section className="sd-filter-group">
        <strong>{l("attributes")}</strong>
        {c.conditions.map(({ field, equals }) => (
          <Button variant="ghost" size="sm" icon="close" key={field} onClick={() => next(c.dropField(field))}>
            {field}
            {equals !== undefined ? " = " + equals : ""}
          </Button>
        ))}
        <div className="sd-pair">
          <Choice
            label={l("filterField")}
            value={f.field ?? ""}
            items={[choiceOf(l("noAttributeFilter")), ...named(c.fields)]}
            change={(v) => next({ field: v || undefined, equals: undefined })}
          />
          {f.field && (
            <Line label={l("exactValue")} value={f.equals ?? ""} change={(v) => field("equals", v)} limit={2000} />
          )}
        </div>
        {f.field && c.conditions.length < 7 && c.fields.length > 1 && (
          <Button size="sm" variant="ghost" onClick={() => next(c.holdField())}>
            {l("anotherField")}
          </Button>
        )}
      </section>
      <section className="sd-filter-group">
        <strong>{l("layout")}</strong>
        <div className="sd-pair">
          <Choice
            label={l("sortAttribute")}
            value={f.orderByField ?? ""}
            items={[choiceOf(l("none")), ...named(c.attributes)]}
            change={(v) => field("orderByField", v)}
          />
          <Choice
            label={l("columnAdd")}
            value=""
            disabled={columns.length >= 12}
            items={[choiceOf(l("select")), ...named(c.attributes.filter((a) => !columns.includes(a.id)))]}
            change={(v) => {
              if (v) columnsOf([...columns, v]);
            }}
          />
        </div>
        {!!columns.length && (
          <Bar>
            {columns.map((key) => (
              <Button size="sm" icon="close" key={key} onClick={() => columnsOf(columns.filter((v) => v !== key))}>
                {key}
              </Button>
            ))}
          </Bar>
        )}
      </section>
    </Modal>
  );
}
// The search input, timers and background requests change independently
// of the rows. Only rebuild a row whose content or selection changed.
const CaseRow = memo(function CaseRow({
  term,
  row,
  current,
  checked,
  operator,
  showState,
  table,
  columns,
  now,
  open,
  toggle,
}: {
  term?: string;
  row: Queue["rows"][number];
  current?: Ref<HTMLButtonElement>;
  checked?: boolean;
  operator?: string | null;
  showState: boolean;
  table: boolean;
  columns?: string[];
  now: number;
  open: (row: Target) => void;
  toggle: Queue["toggle"];
}) {
  const key = row.externalId;
  const { l, time, shortTime, show } = useLabels();
  const name = row.customer || row.ticket?.category || row.title || row.channel || key;
  const priority = row.priority === "urgent" || row.priority === "high";
  const deadline = nextDeadline(row);
  const metadata = priority || row.ai || row.attachments || row.ticket || showState || deadline;
  const summary = row.title && row.title !== name && row.title !== row.preview ? row.title : row.preview;
  if (table) {
    return (
      <tr data-unread={row.unread}>
        <td>
          <div className="sd-table-case">
            {checked !== undefined && (
              <Checkbox
                aria-label={l("select") + " " + row.title}
                checked={checked}
                onCheckedChange={() => toggle(row)}
              />
            )}
            <Button
              variant="bare"
              ref={current}
              aria-label={[name, summary].filter(Boolean).join(" · ")}
              onClick={() => open(row)}
            >
              <span className="sd-table-face">
                <Avatar name={name} size="sm" />
              </span>
              <span className="sd-clamp">
                <Highlight text={name} term={term} />
              </span>
              {row.unread && <span className="sd-dot" aria-label={l("unread")} role="img" />}
              {priority && <Icon name="flag" size={14} />}
              {row.favorite && <Icon name="star" size={14} />}
            </Button>
          </div>
        </td>
        <td>
          <span className="sd-clamp" title={row.preview}>
            <Highlight text={summary || row.preview} term={term} />
          </span>
        </td>
        <td>
          <span className="sd-clamp">{operator || l("unassigned")}</span>
        </td>
        <td>{row.ticket?.state || show(row.state)}</td>
        <td>
          <time title={time(row.updated)} dateTime={new Date(row.updated * 1000).toISOString()}>
            {shortTime(row.updated)}
          </time>
        </td>
        {columns?.map((column) => (
          <td key={column}>
            <span className="sd-clamp">{String(row.fields?.[column] ?? "")}</span>
          </td>
        ))}
      </tr>
    );
  }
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
          {(summary || row.preview || (!metadata && operator)) && (
            <span className="sd-preview">
              <span className="sd-clamp" title={row.preview}>
                <Highlight text={summary} term={term} />
                {row.preview && row.preview !== summary ? <Highlight text={" · " + row.preview} term={term} /> : null}
              </span>
              {!metadata && operator && (
                <span className="sd-operator sd-clamp" title={l("assignee") + " · " + operator}>
                  {operator}
                </span>
              )}
            </span>
          )}
          {metadata && (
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
              {deadline && (
                <span className="sd-clamp sd-warning" title={l(deadline.label) + " · " + time(deadline.value)}>
                  {deadline.at <= now ? l("overdue") : shortTime(deadline.at / 1000)}
                </span>
              )}
            </span>
          )}
        </span>
      </Button>
    </div>
  );
});

const sortLabels = {
  activity: "shortActivity",
  start: "shortStart",
  waiting: "shortWaiting",
  sla: "shortSla",
  reply: "shortReply",
  priority: "sortPriority",
  snooze: "shortSnooze",
} as const;
const pluralStates = { open: "openMany", closed: "closedMany", snoozed: "snoozedMany" } as const;
function QueueMenu<V extends string>({
  label,
  value,
  items,
  change,
  caption,
  compact,
}: {
  label: string;
  value: V;
  items: { value: V; label: string }[];
  change: (value: V) => void;
  caption?: string;
  compact?: string;
}) {
  const selected = caption ?? items.find((item) => item.value === value)?.label;
  const title = label + " · " + selected;
  return (
    <Menu
      label={label}
      align="start"
      trigger={
        <Button
          variant="bare"
          className={compact ? "sd-queue-choice sd-sort-key" : "sd-queue-choice"}
          aria-label={title}
          title={title}
        >
          {compact ? (
            <>
              <span className="sd-sort-full">{selected}</span>
              <span className="sd-sort-short">{compact}</span>
            </>
          ) : (
            <>
              <span>{selected}</span>
              <Icon name="chevronDown" size={14} />
            </>
          )}
        </Button>
      }
    >
      <MenuRadioGroup label={label} value={value} onValueChange={(v) => change(v as V)} options={items} />
    </Menu>
  );
}
export function Cases({
  queue: q,
  table,
  switchView,
  open,
  menu,
  selected,
  searchFocus,
  bulk,
}: {
  queue: Queue;
  open: (row: Target) => void;
  table: boolean;
  switchView: (table: boolean) => void;
  menu: () => void;
  selected?: string;
  searchFocus: number;
  bulk: ReviewControl;
}) {
  const { l, time, shortTime, message } = useLabels();
  const now = useNow(60_000);
  const { filters: f, query, account } = q;
  const refreshing = useDelayed(query.isRefetching && !query.isFetchingNextPage);
  const cases = useRef<HTMLElement>(null);
  useDrawnInTurn(cases, ".sd-case");
  const input = useRef<HTMLInputElement>(null);
  const current = useRef<HTMLButtonElement>(null);
  const listed = q.rows.some((r) => r.externalId === selected);
  useEffect(() => {
    if (selected && listed) current.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected, listed]);
  const [term, search] = useState(f.query ?? "");
  const [searching, expandSearch] = useState(false);
  const visible = searching || !!term || !!f.query;
  const closeSearch = () => {
    search("");
    expandSearch(false);
    if (f.query) q.update({ query: undefined });
  };
  const [older, look] = useState(false);
  const [compose, start] = useState(false);
  const [filters, display] = useState(false);
  const { error, run } = useAction();
  const multi =
    !q.failed &&
    account.canWrite &&
    !account.conversationActionsOnly &&
    hasRight(account.policy, "bulkEdit") &&
    !!account.policy?.grants.includes("bulk") &&
    !!account.policy?.grants.includes("triage");
  const bulkTags = useBulkTags(q, multi);
  const { roster } = useRoster(q, true);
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
    if (searchFocus) {
      expandSearch(true);
      input.current?.focus();
    }
  }, [searchFocus]);
  useEffect(() => {
    if (searching) input.current?.focus();
  }, [searching]);
  const fail = query.isError ? message(query.error) : error;
  const active = Object.entries(f).filter(
    ([k, v]) => !["state", "view", "sort", "ascending", "query"].includes(k) && !!v,
  ).length;
  const shared = account.shared && account.sharedAdminId && f.admin === account.sharedAdminId;
  const queueName =
    q.activeView?.data.name ||
    (shared && !f.team ? l("sharedInbox") : undefined) ||
    account.teams.find((t) => "team:" + t.id === f.team)?.name ||
    roster?.people.find((p) => p.id === f.owner)?.name ||
    account.admins.find((a) => a.id === f.admin)?.name ||
    l(f.view);
  const count =
    !term && !active
      ? q.counts?.[f.view]
      : !term && shared && active === 1 && f.view === "all"
        ? q.counts?.sharedInbox
        : undefined;
  const rows = q.rows.map((row) => (
    <CaseRow
      term={q.filters.query}
      key={row.externalId}
      row={row}
      table={table}
      columns={f.columns}
      current={selected === row.externalId ? current : undefined}
      checked={
        multi && row.kind === "conversation" ? q.selection.some((i) => i.externalId === row.externalId) : undefined
      }
      operator={
        account.service && row.kind === "conversation"
          ? roster?.people.find((p) => p.id === row.ownerId)?.name
          : account.admins.find((a) => a.id === row.admin)?.name
      }
      showState={f.state === "all"}
      now={row.slaDueAt || row.resolutionDueAt ? now : 0}
      open={open}
      toggle={q.toggle}
    />
  ));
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
            onClick={() => void run(() => q.changeLayout({ nav: !q.layout.nav }))}
          />
          <Button className="sd-queue-title" variant="bare" onClick={menu}>
            <Icon name={viewIcons[f.view]} size={16} />
            <strong>{queueName}</strong>
            {f.view === "tickets" && count != null && <span className="sd-total">{count}</span>}
            <Icon name="chevronDown" size={14} />
          </Button>
          {composeNew(account) && (
            <Button
              size="sm"
              variant="ghost"
              icon="plus"
              iconOnly
              title={l("newConversation")}
              aria-label={l("newConversation")}
              disabled={q.failed}
              onClick={() => start(true)}
            />
          )}
          {compose && composeNew(account) && <NewConversation queue={q} review={bulk} close={() => start(false)} />}
          <Button
            size="sm"
            variant={visible ? "well" : "ghost"}
            icon="search"
            iconOnly
            aria-label={l("search")}
            aria-expanded={visible}
            title={l("search")}
            onClick={() => (visible ? closeSearch() : expandSearch(true))}
          />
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
        {visible && (
          <div className="sd-queue-search">
            <Input
              ref={input}
              onKeyDown={(e) => {
                if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
                e.preventDefault();
                closeSearch();
              }}
              size="sm"
              aria-label={l("search")}
              type="search"
              placeholder={l("search")}
              value={term}
              maxLength={250}
              onChange={(e) => search(e.target.value)}
            />
            <CloseButton label={l("closeSearch")} onClick={closeSearch} />
          </div>
        )}
        {visible && canLookBack(q) && (
          <Button variant="ghost" size="sm" onClick={() => look(true)}>
            {l("olderHistory")} · {q.account.historyDays}+
          </Button>
        )}
        {older && canLookBack(q) && <Older queue={q} now={now} close={() => look(false)} />}
        <div className="sd-sort">
          {f.view !== "tickets" && (
            <QueueMenu<Filters["state"]>
              label={l("state")}
              value={f.state}
              items={states.map((value) => ({ value, label: l(value) }))}
              caption={
                count == null
                  ? l(f.state)
                  : count + " " + l(count !== 1 && f.state !== "all" ? pluralStates[f.state] : f.state)
              }
              change={(state) => q.update({ state })}
            />
          )}
          <QueueMenu<Filters["sort"]>
            label={l("order")}
            value={f.sort}
            caption={f.orderByField}
            compact={f.orderByField || l(sortLabels[f.sort])}
            items={[
              { value: "start", label: l("start") },
              { value: "activity", label: l("activity") },
              { value: "waiting", label: l("waitTime") },
              { value: "sla", label: l("nextSla") },
              { value: "reply", label: l("replyTime") },
              { value: "priority", label: l("sortPriority") },
              { value: "snooze", label: l("snoozeTime") },
            ]}
            change={(sort) => q.update({ sort, orderByField: undefined })}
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
        {multi && q.selection.length > 0 && (
          <Bar>
            <strong>
              {q.selection.length} {l("chose")}
            </strong>
            <Button size="sm" disabled={bulk.writing} onClick={q.clear}>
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
              label={l("snoozeFor") + " · " + localZone}
              value=""
              disabled={bulk.busy}
              items={[
                choiceOf(l("select")),
                ...snoozeChoices(now).map((ms) => ({ value: String(ms / 1000), label: time(ms / 1000) })),
              ]}
              change={(v) => {
                if (v) void run(() => bulk.prepare(q.selection, { kind: "snooze", until: Number(v) }));
              }}
            />
            {bulkTags.length > 0 && (
              <Choice
                label={l("bulkTag")}
                value=""
                disabled={bulk.busy}
                items={[choiceOf(l("select")), ...named(bulkTags)]}
                change={(id) => {
                  if (id) void run(() => bulk.prepare(q.selection, { kind: "tag", id }));
                }}
              />
            )}
            <Choice
              label={l("assign")}
              disabled={bulk.busy}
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
        ref={cases}
        aria-busy={query.isFetching}
        data-selecting={q.selection.length > 0}
        aria-label={l("queue")}
      >
        {query.isPending && <LoadingList />}
        {query.isSuccess && q.rows.length === 0 && <p>{l("noResults")}</p>}
        {table && q.rows.length > 0 ? (
          <table className="sd-table" data-custom={!!f.columns?.length} aria-label={l("queue")}>
            <thead>
              <tr>
                <th scope="col">{l("contact")}</th>
                <th scope="col">{l("conversation")}</th>
                <th scope="col">{l("assignee")}</th>
                <th scope="col">{l("state")}</th>
                <th
                  scope="col"
                  aria-label={l("activity")}
                  aria-sort={
                    !f.orderByField && f.sort === "activity" ? (f.ascending ? "ascending" : "descending") : "none"
                  }
                >
                  <Button
                    variant="bare"
                    aria-label={l("activity")}
                    title={l("activity")}
                    onClick={() =>
                      q.update({
                        sort: "activity",
                        orderByField: undefined,
                        ascending: f.sort === "activity" && !f.ascending,
                      })
                    }
                  >
                    <span className="sd-activity-full">{l("activity")}</span>
                    <span className="sd-activity-short">{l("shortActivity")}</span>
                    {!f.orderByField && f.sort === "activity" && (
                      <Icon name={f.ascending ? "sortAsc" : "sortDesc"} size={14} />
                    )}
                  </Button>
                </th>
                {f.columns?.map((column) => (
                  <th
                    key={column}
                    scope="col"
                    aria-sort={f.orderByField === column ? (f.ascending ? "ascending" : "descending") : "none"}
                  >
                    <Button
                      variant="bare"
                      onClick={() =>
                        q.update({ orderByField: column, ascending: f.orderByField !== column || !f.ascending })
                      }
                    >
                      {column}
                      {f.orderByField === column && <Icon name={f.ascending ? "sortAsc" : "sortDesc"} size={14} />}
                    </Button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>{rows}</tbody>
          </table>
        ) : (
          rows
        )}
        {query.hasNextPage && <More loading={query.isFetchingNextPage} load={() => query.fetchNextPage()} />}
      </section>
      <div className="sd-queue-footer">
        <Segmented
          className="sd-view-switch"
          label={l("layout")}
          size="sm"
          value={table ? "table" : "list"}
          onValueChange={(v) => switchView(v === "table")}
          options={[
            {
              value: "list",
              label: (
                <>
                  <Icon name="list" size={16} />
                  <span className="ac-visually-hidden">{l("listView")}</span>
                </>
              ),
              title: l("listView"),
            },
            {
              value: "table",
              label: (
                <>
                  <Icon name="table" size={16} />
                  <span className="ac-visually-hidden">{l("tableView")}</span>
                </>
              ),
              title: l("tableView"),
            },
          ]}
        />
        {q.asOf && (
          <div className="sd-sync ac-iconline">
            {refreshing ? <Spinner size={14} /> : <Icon name="refresh" size={14} />}
            <span title={l("latest") + " · " + time(q.asOf)}>
              <span className="sd-sync-label">{l("latest")} · </span>
              {shortTime(Date.parse(q.asOf) / 1000)}
            </span>
          </div>
        )}
      </div>
      {filters && <FilterPanel queue={q} close={() => display(false)} />}
    </>
  );
}
