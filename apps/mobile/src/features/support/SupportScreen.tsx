import { newClientId } from "@agenteschat/client";
import { DraftShelf } from "@agenteschat/client/lib/support-composer";
import { type Desk, keyOf, type Queue, useDesk, useQueue, useReview } from "@agenteschat/client/lib/support-desk";
import { type Account, type Filters, sorts, states, type Target, views } from "@agenteschat/client/lib/support-types";
import { Fragment, type ReactNode, useEffect, useMemo, useState } from "react";
import { Button, EmptyState, GroupedList, GroupedRow, SearchField, SkeletonList } from "@/ui";
import { SettingsPage } from "../settings/parts";
import { useMeId, useNow, useOrgId } from "../shared/hooks";
import { Administration } from "./Administration";
import { Conversation } from "./Conversation";
import { Check, Field, Heading, join, Named, Notice, Pick, Stack, useAction, useLabels } from "./common";
import { Review } from "./Review";

type Link = { account?: string; externalId?: string };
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
  const header = list ? (
    <>
      {" "}
      {list.items.length > 1 || (!account && list.items.length) ? (
        <Named
          title={l("account")}
          items={list.items.map((a) => ({ id: a.connectionId, name: a.label }))}
          value={account?.connectionId ?? ""}
          change={choose}
        />
      ) : null}
      {account || list.manage ? (
        <Button
          label={l(settings ? "home" : "configuration")}
          variant="text"
          onPress={() => {
            if (!account) pick(undefined);
            edit(!settings);
          }}
        />
      ) : null}
    </>
  ) : null;
  if (!settings && list && !desk.query.isError && account?.policy && account.enabled)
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
          <Button variant="secondary" label={l("retry")} onPress={() => void desk.refresh()} />
        </>
      ) : !list ? (
        <SkeletonList />
      ) : (
        <Stack>
          {header}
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
  header: ReactNode;
  account: Account;
  externalId?: string;
  closeLink: () => void;
}) {
  const q = useQueue(desk, account);
  const { l, message, time, label } = useLabels();
  const now = useNow(60_000);
  const [current, select] = useState<Target>();
  const [failure, failed] = useState("");
  const [filter, expand] = useState(false);
  const [batch, multi] = useState(false);
  const [query, type] = useState("");
  const shelf = useMemo(() => new DraftShelf(q.api), [q.api]);
  const review = useReview(q.api, JSON.stringify(q.selection));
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
    void q.query.refetch();
    return updated;
  };
  const row = q.rows.find((r) => r.externalId === current?.externalId);
  if (current)
    return (
      <Conversation
        key={JSON.stringify(current)}
        queue={q}
        target={current}
        shelf={shelf}
        close={back}
        outdated={!!row && row.version !== current.version}
        follow={refresh}
      />
    );
  if (externalId)
    return (
      <SettingsPage title={l("title")} onRefresh={desk.refresh}>
        <Button variant="text" label={l("inbox")} onPress={back} />
        {failure ? <Notice>{failure}</Notice> : <SkeletonList />}
      </SettingsPage>
    );
  const { filters: f, update, selection } = q;
  const grants = account.policy?.grants ?? [];
  const bulk = account.canWrite && grants.includes("bulk") && grants.includes("triage");
  const selected = (s: Target) => selection.some((i) => i.externalId === s.externalId);
  return (
    <SettingsPage title={l("title")} subtitle={account.label} keyboard onRefresh={desk.refresh}>
      <Stack>
        <SearchField
          placeholder={l("search")}
          accessibilityLabel={l("search")}
          value={query}
          onChangeText={type}
          maxLength={220}
          onSubmitEditing={() => update({ query: query.trim() || undefined })}
        />
        <Pick
          title={l("inboxes")}
          values={views.filter((v) =>
            v === "tickets" ? grants.includes("tickets") : v !== "mine" || !!account.policy?.providerAdminId,
          )}
          value={f.view}
          display={(v) => join(l(v), q.counts?.[v])}
          change={(view) => update({ view })}
        />
        <Button
          label={join(l("filters"), f.view !== "tickets" && label(f.state), label(f.sort))}
          variant="secondary"
          onPress={() => expand(!filter)}
        />
        {filter ? (
          <FiltersPanel
            queue={q}
            changed={(v) => {
              type(v.query ?? "");
              update(v, true);
              expand(false);
            }}
          />
        ) : null}
        {q.stale ? <Notice>{l("stale")}</Notice> : null}
        {bulk ? (
          <Check
            title={l("bulk")}
            value={batch}
            change={(v) => {
              multi(v);
              q.clear();
              review.cancel();
            }}
          />
        ) : null}
        {batch && selection.length > 0 ? (
          <Stack>
            {(["close", "reopen"] as const).map((kind) => (
              <Button
                key={kind}
                disabled={busy || review.busy}
                variant="secondary"
                label={join(l("review"), l(kind), selection.length)}
                onPress={() => void run(() => review.prepare(selection, { kind: kind === "reopen" ? "open" : kind }))}
              />
            ))}
            <Review control={review} finished={() => void q.query.refetch()} />
            <Notice>{error}</Notice>
          </Stack>
        ) : null}
        {q.query.isError ? (
          <>
            <Notice>{message(q.query.error)}</Notice>
            <Button variant="secondary" label={l("retry")} onPress={() => void q.query.refetch()} />
          </>
        ) : !q.query.data ? (
          <SkeletonList />
        ) : q.rows.length ? (
          <GroupedList>
            {q.rows.map((r) => (
              <GroupedRow
                key={r.externalId}
                label={join(r.favorite && l("favorite"), r.customer, r.title || r.externalId)}
                labelLines={2}
                subLines={2}
                sub={join(
                  r.unread && l("unread"),
                  r.preview || r.ticket?.state,
                  label(r.state),
                  time(r.updated),
                  r.attachments && l("attachment"),
                  r.slaDueAt && (Date.parse(r.slaDueAt) < now ? l("overdue") : l("sla") + " · " + time(r.slaDueAt)),
                  r.ai && l("ai"),
                )}
                {...(batch
                  ? { toggle: selected(r), onPress: () => q.toggle(r) }
                  : { chevron: true, onPress: () => select(keyOf(r)) })}
              />
            ))}
            {q.query.hasNextPage ? (
              <GroupedRow
                label={l("more")}
                disabled={q.query.isFetchingNextPage}
                onPress={() => void q.query.fetchNextPage()}
              />
            ) : null}
          </GroupedList>
        ) : (
          <EmptyState size="inline" title={l("noResults")} />
        )}
        <Notice>{join(l("latest"), time(q.asOf))}</Notice>
        {header}
      </Stack>
    </SettingsPage>
  );
}
function FiltersPanel({ queue: q, changed }: { queue: Queue; changed: (v: Partial<Filters>) => void }) {
  const { l } = useLabels();
  const { filters: f, update, account: a } = q;
  const [name, type] = useState("");
  const { busy, error, run } = useAction();
  return (
    <Stack>
      {f.view !== "tickets" && (
        <Pick title={l("state")} values={states} value={f.state} change={(state) => update({ state })} />
      )}
      <Pick title={l("order")} values={sorts} value={f.sort} change={(sort) => update({ sort })} />
      <Check title={l("asc")} value={f.ascending} change={(ascending) => update({ ascending })} />
      <Check title={l("unread")} value={!!f.unread} change={(v) => update({ unread: v || undefined })} />
      <Check title={l("attachment")} value={!!f.attachments} change={(v) => update({ attachments: v || undefined })} />
      <Named
        title={l("teams")}
        none={l("all")}
        items={a.teams.map((t) => ({ ...t, id: "team:" + t.id }))}
        value={f.team ?? ""}
        change={(v) => update({ team: v || undefined })}
      />
      <Named
        title={l("members")}
        none={l("all")}
        items={a.admins}
        value={f.admin ?? ""}
        change={(v) => update({ admin: v || undefined })}
      />
      <Button label={l("reset")} variant="text" onPress={() => changed({})} />
      <Heading word="views" />
      {q.views.map((v) => (
        <Fragment key={v.key}>
          <GroupedList>
            <GroupedRow
              label={v.data.name}
              onPress={() => changed(v.data.filters)}
              sub={v.shared ? l("sharedView") : l("personal")}
            />
            {v.owner === q.userId ? (
              <GroupedRow
                label={l("remove")}
                disabled={busy}
                onPress={() => void run(() => q.save({ kind: "removeView", key: v.key }))}
              />
            ) : null}
          </GroupedList>
        </Fragment>
      ))}
      <Field title={l("name")} value={name} change={type} limit={80} />
      <Button
        variant="secondary"
        label={l("saveView")}
        disabled={!name.trim() || busy}
        onPress={() =>
          void run(async () => {
            await q.save({
              kind: "view",
              shared: false,
              key: newClientId(),
              data: { name: name.trim(), filters: f, favorite: false },
            });
            type("");
          })
        }
      />
      <Notice>{error}</Notice>
    </Stack>
  );
}
