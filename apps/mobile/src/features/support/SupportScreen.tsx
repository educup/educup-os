import { newClientId } from "@agenteschat/client";
import { DraftShelf } from "@agenteschat/client/lib/support-composer";
import { type Desk, keyOf, type Queue, useDesk, useQueue, useReview } from "@agenteschat/client/lib/support-desk";
import { type Account, type Filters, sorts, states, type Target, views } from "@agenteschat/client/lib/support-types";
import { Fragment, useEffect, useMemo, useState } from "react";
import { Button, EmptyState, GroupedList, GroupedRow, SkeletonList } from "@/ui";
import { SettingsPage } from "../settings/parts";
import { useMeId, useOrgId } from "../shared/hooks";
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
          {settings ? (
            <Administration
              desk={desk}
              key={JSON.stringify([account?.connectionId, account?.revision])}
              select={choose}
            />
          ) : account?.policy && account.enabled ? (
            <Inbox
              key={JSON.stringify([account.connectionId, account.revision, account.policy])}
              desk={desk}
              account={account}
              externalId={link}
              closeLink={() => open(undefined)}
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
  desk,
  account,
  externalId,
  closeLink,
}: {
  desk: Desk;
  account: Account;
  externalId?: string;
  closeLink: () => void;
}) {
  const q = useQueue(desk, account);
  const { l, message, time, label } = useLabels();
  const [current, select] = useState<Target>();
  const [failure, failed] = useState("");
  const [filter, expand] = useState(false);
  const [batch, multi] = useState(false);
  const [query, type] = useState("");
  const shelf = useMemo(() => new DraftShelf(q.api), [q.api]);
  const review = useReview(q.api, JSON.stringify(q.selection));
  const { run, busy, error } = useAction();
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
      <>
        <Button variant="text" label={l("inbox")} onPress={back} />
        {failure ? <Notice>{failure}</Notice> : <SkeletonList />}
      </>
    );
  const { filters: f, update, selection } = q;
  const grants = account.policy?.grants ?? [];
  const bulk = account.canWrite && grants.includes("bulk") && grants.includes("triage");
  const selected = (s: Target) => selection.some((i) => i.externalId === s.externalId);
  return (
    <Stack>
      <Pick title={l("inboxes")} values={views} value={f.view} change={(view) => update({ view })} />
      <Field title={l("search")} value={query} change={type} limit={220} />
      <Button variant="secondary" label={l("search")} onPress={() => update({ query: query.trim() || undefined })} />
      <Button
        label={join(l("filters"), label(f.state), label(f.sort))}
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
      <Notice>{join(q.stale && l("stale"), l("latest"), time(q.asOf))}</Notice>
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
              labelLines={3}
              sub={join(
                label(r.kind),
                r.channel,
                r.preview,
                label(r.state),
                time(r.updated),
                r.unread && l("unread"),
                r.attachments && l("attachment"),
                r.sla,
                r.slaDueAt && time(r.slaDueAt),
                r.ai && l("ai"),
                account.admins.find((a) => a.id === r.admin)?.name,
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
    </Stack>
  );
}
function FiltersPanel({ queue: q, changed }: { queue: Queue; changed: (v: Partial<Filters>) => void }) {
  const { l } = useLabels();
  const { filters: f, update, account: a } = q;
  const [name, type] = useState("");
  const { busy, error, run } = useAction();
  return (
    <Stack>
      <Pick title={l("state")} values={states} value={f.state} change={(state) => update({ state })} />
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
