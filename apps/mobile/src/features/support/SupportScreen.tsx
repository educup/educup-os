import { newClientId } from "@agenteschat/client";
import { composeNew, dayBound, localDate, snoozeChoices } from "@agenteschat/client/lib/support-actions";
import { DraftShelf } from "@agenteschat/client/lib/support-composer";
import {
  type Desk,
  keyOf,
  type Queue,
  useBulkTags,
  useDesk,
  useFilterChoices,
  useQueue,
  useReview,
} from "@agenteschat/client/lib/support-desk";
import { canLookBack } from "@agenteschat/client/lib/support-history";
import { nextDeadline } from "@agenteschat/client/lib/support-presentation";
import { useRoster } from "@agenteschat/client/lib/support-service";
import { type Account, type Filters, sorts, states, type Target, views } from "@agenteschat/client/lib/support-types";
import { localZone, responseFilters, slaStatus } from "@agenteschat/client/lib/support-words";
import { hasRight } from "@agenteschat/ui/support-access";
import { Fragment, memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import {
  Button,
  EmptyState,
  GroupedList,
  GroupedRow,
  Icon,
  IconButton,
  ListRow,
  PersonAvatar,
  SearchField,
  Sheet,
  SheetBar,
  SkeletonList,
  Text,
  useRowSize,
} from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { SettingsPage } from "../settings/parts";
import { useMeId, useNow, useOrgId } from "../shared/hooks";
import { NewMessage } from "./Actions";
import { Administration } from "./Administration";
import { Conversation } from "./Conversation";
import {
  Check,
  Field,
  FilterBar,
  Heading,
  join,
  More,
  Named,
  Notice,
  Pick,
  Stack,
  useAction,
  useLabels,
} from "./common";
import { Dashboard } from "./Dashboard";
import { Older } from "./HistoryTools";
import { Review } from "./Review";
import { OwnerFilter, ServiceMenu } from "./Service";

type Link = { account?: string; externalId?: string };
type Transition = (next: () => void) => void;
export function SupportScreen(props: Link) {
  const org = useOrgId();
  const id = useMeId() ?? "";
  return <Workspace key={JSON.stringify([org, id])} {...props} orgId={org} userId={id} />;
}
function Workspace({ account: initial, externalId, orgId, userId }: Link & { orgId: string; userId: string }) {
  const { l, message } = useLabels();
  const [preferred, pick] = useState(initial);
  const [link, open] = useState(externalId);
  const [setup, edit] = useState(false);
  const desk = useDesk(orgId, userId, preferred);
  const { list, account } = desk;
  const choose = (id: string) => {
    open(undefined);
    pick(id);
    edit(false);
  };
  const settings = setup || (!account && !!list?.manage);
  const header = (leave: Transition) =>
    list ? (
      <>
        {list.items.length > 1 || (!account && list.items.length) ? (
          <Named
            title={l("account")}
            items={list.items.map((a) => ({ id: a.connectionId, name: a.label }))}
            value={account?.connectionId ?? ""}
            change={(id) => leave(() => choose(id))}
          />
        ) : null}
        {account || list.manage ? (
          <Button
            label={l(settings ? "home" : "configuration")}
            variant="text"
            onPress={() =>
              leave(() => {
                if (!account) pick(undefined);
                edit(!settings);
              })
            }
          />
        ) : null}
      </>
    ) : null;
  if (!settings && list && account?.policy && account.enabled)
    return (
      <Inbox
        key={JSON.stringify([account.connectionId, account.revision, account.policy])}
        header={header}
        desk={desk}
        account={account}
        externalId={link}
        closeLink={() => open(undefined)}
      />
    );
  return (
    <SettingsPage title={l("title")} subtitle={account?.label} keyboard onRefresh={desk.refresh}>
      {desk.query.isError ? (
        <>
          <Notice>{message(desk.query.error)}</Notice>
          <Button wrap variant="secondary" label={l("retry")} onPress={() => void desk.refresh()} />
        </>
      ) : !list ? (
        <SkeletonList />
      ) : (
        <Stack>
          {header((next) => next())}
          {settings ? (
            <Administration
              desk={desk}
              key={JSON.stringify([account?.connectionId, account?.revision])}
              select={choose}
            />
          ) : (
            <Notice>{l(account ? "notReady" : "noAccess")}</Notice>
          )}
        </Stack>
      )}
    </SettingsPage>
  );
}

function Inbox({
  header,
  desk,
  account,
  externalId,
  closeLink,
}: {
  desk: Desk;
  header: (leave: Transition) => ReactNode;
  account: Account;
  externalId?: string;
  closeLink: () => void;
}) {
  const q = useQueue(desk, account);
  const { roster } = useRoster(q, true);
  const { l, message, time, label } = useLabels();
  const [current, select] = useState<Target>();
  const [failure, failed] = useState("");
  const [sheet, openSheet] = useState<"filters" | "dashboard" | "account" | "olderHistory">();
  const dismiss = () => openSheet(undefined);
  // Navigating away first can strand a native sheet over the next screen on iOS.
  const destination = useRef<(() => void) | undefined>(undefined);
  const afterDismiss: Transition = (next) => {
    destination.current = next;
    dismiss();
  };
  const [batch, multi] = useState(false);
  const [query, type] = useState("");
  const shelf = useMemo(() => new DraftShelf(q.api), [q.api]);
  const { fetchNextPage } = q.query;
  const more = useCallback(() => fetchNextPage(), [fetchNextPage]);
  const [compose, start] = useState(false);
  const review = useReview(q.api, JSON.stringify([q.selection, q.failed]));
  const { run, busy, error } = useAction();
  const change = q.update;
  const searched = q.filters.query ?? "";
  useEffect(() => {
    if (query.trim() === searched) return;
    const timer = setTimeout(() => change({ query: query.trim() || undefined }), 300);
    return () => clearTimeout(timer);
  }, [change, query, searched]);
  const back = () => {
    select(undefined);
    closeLink();
    failed("");
  };
  useEffect(() => {
    if (!externalId) return;
    const kill = new AbortController();
    void q.api.get<Target>("current", { externalId }, kill.signal).then(
      (v) => {
        if (!kill.signal.aborted) select(v);
      },
      (err) => {
        if (!kill.signal.aborted) failed(message(err));
      },
    );
    return () => kill.abort();
  }, [externalId, q.api, message]);
  const refresh = async (id: string) => {
    const updated = await q.api.get<Target>("current", { externalId: id });
    select((active) => (active === current ? updated : active));
    if (desk.query.isError) void desk.query.refetch();
    void q.query.refetch();
    return updated;
  };
  const bulkTags = useBulkTags(q, batch);
  const now = useNow(60_000);
  const row = q.rows.find((r) => r.externalId === current?.externalId);
  if (current)
    return (
      <Conversation
        key={JSON.stringify(current)}
        queue={q}
        target={current}
        shelf={shelf}
        close={back}
        outdated={q.failed || (!!row && row.version !== current.version)}
        follow={refresh}
      />
    );
  if (externalId)
    return (
      <SettingsPage title={l("title")} onRefresh={desk.refresh}>
        <Button wrap variant="text" label={l("inbox")} onPress={back} />
        {failure ? <Notice>{failure}</Notice> : <SkeletonList />}
      </SettingsPage>
    );
  const { filters: f, update, selection } = q;
  const grants = account.policy?.grants ?? [];
  const bulk =
    !q.failed &&
    account.canWrite &&
    !account.conversationActionsOnly &&
    hasRight(account.policy, "bulkEdit") &&
    grants.includes("bulk") &&
    grants.includes("triage");
  const availableViews = views.filter((v) =>
    v === "tickets"
      ? grants.includes("tickets")
      : v !== "mine" || !!account.service || !!account.policy?.providerAdminId,
  );
  const showReports = account.service || hasRight(account.policy, "teamReports");
  const canStart = composeNew(account) && !selection.length && !batch;
  // Keep the message form and the review on one screen. The queue, search
  // and bulk actions cannot take focus while a recipient is being confirmed.
  if (compose && canStart)
    return (
      <SettingsPage key="compose" title={l("newConversation")} keyboard toolbar onRefresh={desk.refresh}>
        <Stack>
          <NewMessage queue={q} review={review} cancel={() => start(false)} />
          <Review
            control={review}
            finished={(results) => {
              if (results.length === 1 && results[0]?.state === "done") start(false);
              void q.query.refetch();
            }}
          />
        </Stack>
      </SettingsPage>
    );
  const filter = sheet === "filters";
  return (
    <SettingsPage key="inbox" title={l("title")} keyboard onRefresh={desk.refresh}>
      <Stack>
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2] }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Button
              size="sm"
              variant="text"
              wrap
              label={account.label}
              hint={l("account")}
              expanded={sheet === "account"}
              onPress={() => openSheet("account")}
            />
          </View>
          {showReports ? (
            <View style={{ flexShrink: 1, maxWidth: "48%" }}>
              <Button
                size="sm"
                variant="secondary"
                wrap
                label={l("dashboard")}
                onPress={() => openSheet("dashboard")}
              />
            </View>
          ) : null}
          {canStart ? (
            <IconButton
              icon="plus"
              label={l("newConversation")}
              disabled={review.writing}
              onPress={() => {
                review.cancel();
                start(true);
              }}
            />
          ) : null}
        </View>
        <SearchField
          placeholder={l("search")}
          accessibilityLabel={l("search")}
          value={query}
          onChangeText={type}
          maxLength={220}
          onSubmitEditing={() => update({ query: query.trim() || undefined })}
        />
        <FilterBar
          items={availableViews.map((key) => ({ key, label: l(key), count: q.counts?.[key] }))}
          value={f.view}
          onChange={(key) => {
            const view = availableViews.find((item) => item === key);
            if (view && view !== f.view) {
              review.cancel();
              multi(false);
              dismiss();
              update({ view, owner: undefined });
            }
          }}
        />
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[3] }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Button
              size="sm"
              icon="filter"
              wrap
              expanded={filter}
              label={join(
                l("filters"),
                f.view !== "tickets" && label(f.state),
                (f.sort !== "activity" || f.ascending) && label(f.sort),
                f.ascending && l("asc"),
              )}
              hint={join(l("order"), label(f.sort))}
              variant={filter ? "secondary" : "text"}
              onPress={() => openSheet("filters")}
            />
          </View>
          {canLookBack(q) && !query.trim() ? (
            <IconButton icon="clock" label={l("olderHistory")} onPress={() => openSheet("olderHistory")} />
          ) : null}
          {bulk && f.view !== "tickets" ? (
            <Button
              size="sm"
              wrap
              disabled={review.writing}
              label={batch ? l("cancel") : l("select")}
              variant={batch ? "secondary" : "text"}
              onPress={() => {
                multi(!batch);
                q.clear();
                review.cancel();
              }}
            />
          ) : null}
        </View>
        {canLookBack(q) && query.trim() ? (
          <Button
            variant="text"
            size="sm"
            wrap
            label={join(l("olderHistory"), account.historyDays + "+")}
            onPress={() => openSheet("olderHistory")}
          />
        ) : null}
        <Sheet
          open={!!sheet && !filter}
          onClose={dismiss}
          onGone={() => {
            const go = destination.current;
            destination.current = undefined;
            go?.();
          }}
          detents={[0.85, 1]}
          header={<SheetBar title={l(sheet ?? "account")} onClose={dismiss} />}
        >
          {sheet === "account" ? (
            <Stack>
              {account.service ? <ServiceMenu q={q} close={dismiss} /> : null}
              {header(afterDismiss)}
            </Stack>
          ) : sheet === "dashboard" && showReports ? (
            <Dashboard queue={q} />
          ) : sheet === "olderHistory" && canLookBack(q) ? (
            <Older key={q.filters.view} queue={q} now={now} />
          ) : null}
        </Sheet>
        {filter ? (
          <FiltersPanel
            close={dismiss}
            query={query.trim() || undefined}
            queue={q}
            changed={(v) => {
              type(v.query ?? "");
              update(v, true);
              dismiss();
            }}
          />
        ) : null}
        {q.stale ? <Notice>{l("stale")}</Notice> : null}
        {bulk && batch && selection.length > 0 ? (
          <Stack>
            {(["close", "reopen"] as const).map((kind) => (
              <Button
                wrap
                key={kind}
                disabled={busy || review.busy || !!review.batch}
                variant="secondary"
                label={join(l("review"), l(kind), selection.length)}
                onPress={() => void run(() => review.prepare(selection, { kind: kind === "reopen" ? "open" : kind }))}
              />
            ))}
            {!review.busy && !review.batch ? (
              <Stack>
                <Named
                  title={join(l("snoozeFor"), localZone)}
                  value=""
                  none={l("select")}
                  items={snoozeChoices(now).map((ms) => ({ id: String(ms / 1000), name: time(ms / 1000) }))}
                  change={(v) => {
                    if (v) void run(() => review.prepare(selection, { kind: "snooze", until: Number(v) }));
                  }}
                />
                <Named
                  title={l("assign")}
                  value=""
                  none={l("select")}
                  items={[{ id: "0", name: l("unassigned") }, ...account.admins]}
                  change={(id) => {
                    if (id) void run(() => review.prepare(selection, { kind: "assign", type: "admin", id }));
                  }}
                />
                {bulkTags.length > 0 ? (
                  <Named
                    title={l("bulkTag")}
                    items={bulkTags}
                    value=""
                    none={l("select")}
                    change={(id) => {
                      if (id) void run(() => review.prepare(selection, { kind: "tag", id }));
                    }}
                  />
                ) : null}
              </Stack>
            ) : null}
            <Review control={review} finished={() => void q.query.refetch()} />
            <Notice>{error}</Notice>
          </Stack>
        ) : null}
        {q.query.isError && !q.rows.length ? (
          <>
            <Notice>{message(q.query.error)}</Notice>
            <Button wrap variant="secondary" label={l("retry")} onPress={() => void q.query.refetch()} />
          </>
        ) : !q.query.data ? (
          <SkeletonList />
        ) : q.rows.length ? (
          <CaseList
            rows={q.rows}
            operators={account.service ? roster?.people : undefined}
            admins={account.admins}
            selection={selection}
            pickingCases={batch && bulk}
            toggle={q.toggle}
            select={select}
            more={q.query.hasNextPage ? more : undefined}
            loading={q.query.isFetchingNextPage}
          />
        ) : (
          <EmptyState size="inline" title={l("noResults")} />
        )}
        {q.asOf ? <Notice>{join(l("latest"), time(q.asOf))}</Notice> : null}
      </Stack>
    </SettingsPage>
  );
}
// Keystrokes in the search field do not change the displayed results until
// the debounced filter is committed. Keep the rows and their date labels intact.
const CaseList = memo(function CaseList({
  rows,
  operators,
  admins,
  selection,
  pickingCases,
  toggle,
  select,
  more,
  loading,
}: {
  rows: Queue["rows"];
  operators?: Account["admins"];
  admins: Account["admins"];
  selection: Target[];
  pickingCases: boolean;
  toggle: Queue["toggle"];
  select: (target: Target) => void;
  more?: () => Promise<unknown>;
  loading: boolean;
}) {
  const { l, time, shortTime, label } = useLabels();
  const { avatar } = useRowSize();
  const now = useNow(60_000);
  const selected = (s: Target) => selection.some((i) => i.externalId === s.externalId);
  return (
    <>
      <GroupedList>
        {rows.map((r) => {
          const name = r.customer || r.ticket?.category || r.title || r.channel || r.externalId;
          const title = r.title && r.title !== name && r.title !== r.preview ? r.title : "";
          const who =
            (operators && r.kind === "conversation"
              ? operators.find((p) => p.id === r.ownerId)?.name
              : admins.find((a) => a.id === r.admin)?.name) ?? l("unassigned");
          const urgent = r.priority === "urgent" || r.priority === "high";
          const due = nextDeadline(r);
          const overdue = due && due.at <= now;
          const deadline = due && (overdue ? l("overdue") : shortTime(due.value, now));
          const picking = pickingCases && r.kind === "conversation";
          return (
            <ListRow
              key={r.externalId}
              leading={
                picking ? <Icon name={selected(r) ? "checkc" : "issue"} /> : <PersonAvatar name={name} size={avatar} />
              }
              title={name}
              titleAside={r.favorite ? <Icon name="star" filled /> : undefined}
              time={shortTime(r.updated, now)}
              dot={r.unread}
              unread={r.unread}
              over={
                <Text variant="small" tone={r.unread ? "ink" : "ink2"} numberOfLines={1}>
                  {join(title, r.preview || r.ticket?.state || r.channel)}
                </Text>
              }
              sub={
                <Text variant="caption" tone="muted" numberOfLines={1}>
                  {deadline ? (
                    <Text variant="caption" tone={overdue ? "danger" : "ink2"}>
                      {deadline} ·{" "}
                    </Text>
                  ) : null}
                  {join(
                    urgent && l("priority"),
                    r.ticket?.state || label(r.state),
                    who,
                    r.ai && l("ai"),
                    r.attachments && l("attachment"),
                  )}
                </Text>
              }
              accessibilityLabel={join(
                r.unread && l("unread"),
                r.favorite && l("favorite"),
                name,
                title,
                r.preview,
                r.ticket?.state || label(r.state),
                who,
                urgent && l("priority"),
                time(r.updated),
                r.attachments && l("attachment"),
                overdue && l("overdue"),
                due && join(l(due.label), time(due.value)),
                r.ai && l("ai"),
              )}
              accessibilityRole={picking ? "checkbox" : "button"}
              accessibilityState={picking ? { checked: selected(r) } : undefined}
              onPress={() => (picking ? toggle(r) : select(keyOf(r)))}
            />
          );
        })}
      </GroupedList>
      {more ? <More loading={loading} load={more} /> : null}
    </>
  );
});
function FiltersPanel({
  close,
  queue: q,
  query,
  changed: apply,
}: {
  close: () => void;
  queue: Queue;
  query?: string;
  changed: (v: Partial<Filters>) => void;
}) {
  const { l, label } = useLabels();
  const a = q.account;
  const [open, present] = useState(true);
  const result = useRef<Partial<Filters> | undefined>(undefined);
  const changed = (value: Partial<Filters>) => {
    result.current = value;
    present(false);
  };
  const [editing, setFilters] = useState(q.filters);
  const update = (patch: Partial<Filters>) => setFilters((prev) => ({ ...prev, ...patch }));
  const [from, fromDay] = useState(q.filters.after ? localDate(Date.parse(q.filters.after)).slice(0, 10) : "");
  const [to, toDay] = useState(q.filters.before ? localDate(Date.parse(q.filters.before)).slice(0, 10) : "");
  const f = { ...editing, query, after: dayBound(from, false), before: dayBound(to, true) };
  const invalid = !!((from && !f.after) || (to && !f.before) || (f.after && f.before && f.after > f.before));

  const c = useFilterChoices(q, f);
  const [shared, share] = useState(false);
  const [audience, restrict] = useState("");
  const [name, type] = useState("");
  const { busy, error, run } = useAction();
  return (
    <Sheet
      open={open}
      onClose={() => present(false)}
      onGone={() => {
        if (result.current) apply(result.current);
        else close();
      }}
      detents={[0.92, 1]}
      header={
        <SheetBar
          title={l("filters")}
          onClose={() => present(false)}
          trailing={
            <Button size="sm" label={l("apply")} variant="text" disabled={invalid || busy} onPress={() => changed(f)} />
          }
        />
      }
    >
      <Stack>
        {f.view !== "tickets" && (
          <Pick title={l("state")} values={states} value={f.state} change={(state) => update({ state })} />
        )}
        <Pick
          title={l("order")}
          values={sorts}
          value={f.sort}
          change={(sort) => update({ sort, orderByField: undefined })}
        />
        <Named
          title={l("sortAttribute")}
          value={f.orderByField ?? ""}
          none={l("none")}
          items={c.attributes}
          change={(v) => update({ orderByField: v || undefined })}
        />
        <Check title={l("asc")} value={f.ascending} change={(ascending) => update({ ascending })} />
        <Named
          title={l("searchIn")}
          value={f.in ?? ""}
          none={l("searchEverywhere")}
          items={c.scopes.map((id) => ({
            id,
            name: l(
              id === "messages"
                ? "transcript"
                : id === "contacts"
                  ? "contacts"
                  : id === "metadata"
                    ? "searchMeta"
                    : "notes",
            ),
          }))}
          change={(v) => update({ in: (v || undefined) as Filters["in"] })}
        />
        <Named
          title={l("channel")}
          value={f.channel ?? ""}
          none={l("allChannels")}
          items={c.channels}
          change={(v) => update({ channel: v || undefined })}
        />
        {f.view === "tickets" ? (
          <Field
            title={l("ticketState")}
            value={f.ticketState ?? ""}
            change={(v) => update({ ticketState: v || undefined })}
            limit={100}
          />
        ) : null}
        <Pick
          title={l("importance")}
          values={["", "urgent", "high", "medium", "low", "none"]}
          value={f.priority ?? ""}
          display={(v) => (v ? label(v) : l("all"))}
          change={(v) => update({ priority: v || undefined })}
        />
        <Pick
          title={l("slaState")}
          values={["", "hit", "missed", "active", "overdue", "canceled"]}
          value={f.sla ?? ""}
          display={(v) => (v ? slaStatus(l, v) : l("allStates"))}
          change={(v) => update({ sla: v || undefined })}
        />
        {f.view !== "tickets"
          ? responseFilters(l).map((c) => (
              <Pick
                key={c.key}
                title={c.title}
                value={f[c.key] ?? ""}
                values={c.items.map((v) => v.value)}
                display={(key) => c.items.find((v) => v.value === key)?.label ?? l("all")}
                change={(value) => update({ [c.key]: value || undefined })}
              />
            ))
          : null}
        <Check title={l("unread")} value={!!f.unread} change={(v) => update({ unread: v || undefined })} />
        <Check
          title={l("attachment")}
          value={!!f.attachments}
          change={(v) => update({ attachments: v || undefined })}
        />
        <Heading word="assignee" />
        {a.service && (
          <OwnerFilter q={q} value={f.owner ?? ""} pick={(id) => update({ owner: id || undefined, view: "all" })} />
        )}
        <Named
          title={l("teams")}
          none={l("all")}
          items={a.teams.map((t) => ({ ...t, id: "team:" + t.id }))}
          value={f.team ?? ""}
          change={(v) => update({ team: v || undefined })}
        />
        <Named
          title={l("members")}
          none={l("allMembers")}
          items={a.admins}
          value={f.admin ?? ""}
          change={(v) => update({ admin: v || undefined })}
        />
        <Heading word="date" />
        <Pick
          title={l("filterDate")}
          values={["activity", "start", "lastReply", "lastCustomer"] as const}
          value={f.dateField ?? "activity"}
          display={(v) => label(v)}
          change={(v) => update({ dateField: v === "activity" ? undefined : v })}
        />
        <Notice>{join(l("formatLocal"), localZone)}</Notice>
        <Field title={join(l("from"), "YYYY-MM-DD")} value={from} change={fromDay} limit={10} />
        <Field title={join(l("until"), "YYYY-MM-DD")} value={to} change={toDay} limit={10} />
        {invalid ? <Notice>{l("invalidDateRange")}</Notice> : null}
        <Heading word="attributes" />
        {c.conditions.map(({ field, equals }) => (
          <Button
            wrap
            variant="text"
            size="sm"
            key={field}
            label={join(l("remove"), field, equals)}
            onPress={() => update(c.dropField(field))}
          />
        ))}
        <Named
          title={l("filterField")}
          value={f.field ?? ""}
          none={l("noAttributeFilter")}
          items={c.fields}
          change={(v) => update({ field: v || undefined, equals: undefined })}
        />
        {f.field ? (
          <Field title={l("exactValue")} value={f.equals ?? ""} change={(v) => update({ equals: v || undefined })} />
        ) : null}
        {f.field && c.conditions.length < 7 && c.fields.length > 1 ? (
          <Button variant="text" label={l("anotherField")} onPress={() => update(c.holdField())} />
        ) : null}
        <Heading word="tags" />
        <Field title={l("filterTag")} value={c.term} change={c.search} />
        {c.selected.length < 20 ? (
          <Named
            title={l("tagAdd")}
            value=""
            none={l("select")}
            items={c.available}
            change={(v) => {
              if (v) update(c.addTag(v));
            }}
          />
        ) : null}
        {c.selected.map((id) => (
          <Check
            title={c.tags.find((t) => t.id === id)?.name ?? id}
            value
            key={id}
            change={() => update(c.removeTag(id))}
          />
        ))}
        {c.selected.length > 1 ? (
          <Check
            title={l("matchAllTags")}
            value={f.matchTags === "all"}
            change={(v) => update({ matchTags: v ? "all" : undefined })}
          />
        ) : null}
        <Button centered wrap label={l("reset")} variant="text" onPress={() => changed({})} />
        <Heading word="views" />
        {q.views.map((v) => (
          <Fragment key={v.key}>
            <GroupedList>
              <GroupedRow
                label={v.data.name}
                labelLines={0}
                subLines={0}
                chevron
                onPress={() => changed(v.data.filters)}
                sub={l(v.shared ? "sharedFilters" : "privateFilters")}
              />
              {v.owner === q.userId ? (
                <GroupedRow
                  danger
                  label={l("remove")}
                  disabled={busy}
                  onPress={() => void run(() => q.save({ kind: "removeView", key: v.key }))}
                />
              ) : null}
            </GroupedList>
          </Fragment>
        ))}
        {hasRight(a.policy, "publishView") && a.policy?.grants.includes("share") ? (
          <Check title={l("sharedView")} value={shared} change={share} />
        ) : null}
        {shared ? (
          <Named
            title={l("viewAudience")}
            value={audience}
            none={l("allSupport")}
            items={
              a.policy?.queueIds.map((id) => ({
                id,
                name: a.teams.find((t) => "team:" + t.id === id)?.name || (id === "unassigned" ? l("unassigned") : id),
              })) ?? []
            }
            change={restrict}
          />
        ) : null}
        <Field title={l("name")} value={name} change={type} limit={80} />
        <Button
          wrap
          variant="secondary"
          label={l("saveView")}
          disabled={!name.trim() || busy || invalid}
          onPress={() =>
            void run(async () => {
              await q.save({
                kind: "view",
                shared,
                key: newClientId(),
                data: {
                  name: name.trim(),
                  filters: f,
                  favorite: false,
                  audience: shared && audience ? audience : undefined,
                },
              });
              type("");
            })
          }
        />
        <Notice>{error}</Notice>
      </Stack>
    </Sheet>
  );
}
