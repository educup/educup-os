import { DraftShelf } from "@agenteschat/client/lib/support-composer";
import { type Desk, keyOf, useDesk, useQueue, useReview } from "@agenteschat/client/lib/support-desk";
import type { Account, Target } from "@agenteschat/client/lib/support-types";
import { Button, Icon, Select } from "@agenteschat/ui";
import {
  type CSSProperties,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { usePageTitle } from "@/lib/page-title";
import { Alert, Bar, Modal, named, Stack, useAction, useLabels } from "./common";
import { Cases, Navigation, Performance } from "./Queue";
import { OperationReview } from "./Review";
import { CaseRoom, LoadingRoom } from "./Room";
import "./support.css";

const Settings = lazy(() => import("./Settings"));
type Address = { account?: string; case?: string; settings?: 1 };
type RouteProps = { search: Address; go: (search: Address, replace?: boolean) => void };
export function SupportDesk(props: RouteProps) {
  const { org, me } = useOrg();
  return <AccountDesk key={org.id + ":" + me.user.id} {...props} orgId={org.id} userId={me.user.id} />;
}
function AccountDesk({ search, go, orgId, userId }: RouteProps & { orgId: string; userId: string }) {
  const { l, message } = useLabels();
  usePageTitle([l("title")]);
  const desk = useDesk(orgId, userId, search.account);
  const { list, account, query } = desk;
  if (query.isPending) return <LoadingList />;
  if (!list || (query.isError && (search.settings || !account?.policy)))
    return (
      <div className="sd-empty">
        <Alert value={message(query.error)} />
        <Button onClick={() => void desk.refresh()}>{l("retry")}</Button>
      </div>
    );
  const settings = search.settings === 1 || (!account && list.manage);
  return (
    <div className="sd-page">
      <header className="sd-heading">
        <h1>
          <Icon name="headphones" size={18} />
          {l("title")}
        </h1>
        {list.items.length > 1 ? (
          <div className="sd-accounts">
            <Select
              size="sm"
              aria-label={l("account")}
              placeholder={l("account")}
              options={named(list.items.map((a) => ({ id: a.connectionId, name: a.label })))}
              value={account?.connectionId ?? ""}
              onValueChange={(id) => go({ account: id, settings: search.settings })}
            />
          </div>
        ) : (
          <span className="sd-account">{account?.label}</span>
        )}
        <Bar>
          {account?.policy && !account.canWrite && !settings && (
            <span className="sd-readonly">
              <Icon name="eye" size={14} />
              {l("readOnly")}
            </span>
          )}
          {account && (
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="refresh"
              aria-label={l("refresh")}
              title={l("refresh")}
              onClick={() => void desk.refresh()}
            />
          )}
          {(list.manage || account) && (
            <Button
              size="sm"
              icon={settings ? "inbox" : "settings"}
              variant="ghost"
              iconOnly={!settings}
              title={l(settings ? "inbox" : "configuration")}
              aria-label={l(settings ? "inbox" : "configuration")}
              disabled={settings && !account}
              onClick={() => go({ ...search, settings: settings ? undefined : 1 })}
            >
              {l(settings ? "inbox" : "configuration")}
            </Button>
          )}
        </Bar>
      </header>
      {settings ? (
        <Suspense fallback={<LoadingList />}>
          <Settings
            key={(account?.connectionId ?? "") + ":" + account?.revision}
            desk={desk}
            select={(id) => go({ account: id, settings: 1 }, true)}
            exit={() => go({ account: account?.connectionId })}
          />
        </Suspense>
      ) : account?.policy && account.enabled ? (
        <Workspace
          key={JSON.stringify([account.connectionId, account.revision, account.policy, desk.userId])}
          account={account}
          desk={desk}
          go={go}
          search={search}
        />
      ) : (
        <div className="sd-empty">
          <p>{l(account ? "notReady" : "noAccess")}</p>
          {list.items.length > 0 && !account && <Button onClick={() => go({}, true)}>{l("inbox")}</Button>}
        </div>
      )}
    </div>
  );
}
function Workspace({ account, desk, go, search }: RouteProps & { account: Account; desk: Desk }) {
  const q = useQueue(desk, account);
  const { l } = useLabels();
  const [dialog, show] = useState<"inboxes" | "report" | undefined>();
  const [selection, select] = useState<Target>();
  // Router navigation commits asynchronously. Keep the outgoing case intact
  // until the address changes instead of starting a lookup for that old ID.
  const incoming = useRef<Target | null>(null);
  const [focus, setFocus] = useState<"case" | "details">("case");
  const [searchFocus, find] = useState(0);
  const [shown, display] = useState(false);
  const [warning, warn] = useState("");
  const { message } = useLabels();
  const current = selection?.externalId === search.case ? selection : undefined;
  const row = q.rows.find((v) => v.externalId === search.case);
  const shelf = useMemo(() => new DraftShelf(q.api), [q.api]);
  const open = useCallback(
    (selected?: Target) => {
      setFocus("case");
      const next = selected ? keyOf(selected) : null;
      incoming.current = next;
      display(false);
      // Reselecting an updated row doesn't change the URL.
      select((previous) => (next && next.externalId === previous?.externalId ? next : previous));
      warn("");
      go({ account: account.connectionId, case: selected?.externalId });
    },
    [account.connectionId, go],
  );
  const { run, error } = useAction();
  const reload = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!search.case) return;
    return () => {
      reload.current?.abort();
      reload.current = null;
    };
  }, [search.case]);
  const refresh = async () => {
    if (!search.case) return;
    reload.current?.abort();
    const controller = new AbortController();
    reload.current = controller;
    try {
      const next = await q.api.get<Target>("current", { externalId: search.case }, controller.signal);
      if (controller.signal.aborted) return;
      select(next);
      warn("");
      if (desk.query.isError) void desk.query.refetch();
      void q.query.refetch();
      return next;
    } catch (e) {
      if (!controller.signal.aborted) warn(message(e));
    }
  };
  useLayoutEffect(() => {
    if (current) {
      if (incoming.current?.externalId === current.externalId) incoming.current = null;
      return;
    }
    const picked = incoming.current;
    incoming.current = null;
    if (!search.case || picked?.externalId === search.case) {
      select(search.case ? (picked ?? undefined) : undefined);
      return;
    }
    // Direct links and browser history still require a server-side lookup.
    const controller = new AbortController();
    warn("");
    void q.api.get<Target>("current", { externalId: search.case }, controller.signal).then(
      (v) => {
        if (!controller.signal.aborted) select(v);
      },
      (e) => {
        if (!controller.signal.aborted) warn(message(e));
      },
    );
    return () => controller.abort();
  }, [search.case, current, q.api, message]);
  const bulk = useReview(q.api, JSON.stringify([q.selection, q.failed]));
  const { layout } = q;
  const adjust = (index: number, px: number) => {
    const columns = layout.columns.slice();
    columns[index] = Math.max(160, Math.min(540, Math.round(px)));
    void run(() => q.changeLayout({ ...layout, columns }));
  };
  const style = {
    "--sd-nav": layout.columns[0] + "px",
    "--sd-list": layout.columns[1] + "px",
    "--sd-side": layout.columns[2] + "px",
  } as CSSProperties;
  const searchInput = () => {
    display(true);
    find((v) => v + 1);
  };
  const destination = shown || !search.case ? "list" : focus;
  const first = q.rows[0];
  useEffect(() => {
    const navigate = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.repeat ||
        e.altKey ||
        e.shiftKey ||
        dialog ||
        bulk.busy ||
        bulk.batch ||
        document.querySelector('.ac-dialog__scrim, [aria-modal="true"],[role=menu],[role=listbox]')
      )
        return;
      if (
        e.target instanceof HTMLElement &&
        (e.target.closest("input,textarea,select,[role=textbox],[role=combobox],[contenteditable=true]") ||
          e.target.isContentEditable)
      )
        return;
      const key = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey) {
        if (key === "p") {
          e.preventDefault();
          searchInput();
        }
        return;
      }
      if (key !== "j" && key !== "k") return;
      const i = q.rows.findIndex((v) => v.externalId === search.case);
      const next = q.rows[i === -1 ? (key === "j" ? 0 : q.rows.length - 1) : i + (key === "j" ? 1 : -1)];
      if (!next) return;
      e.preventDefault();
      display(false);
      open(next);
    };
    window.addEventListener("keydown", navigate);
    return () => window.removeEventListener("keydown", navigate);
  });
  return (
    <>
      <div className="sd-desk" data-focus={destination} data-nav={layout.nav} data-side={layout.details} style={style}>
        {layout.nav && (
          <nav className="sd-nav" aria-label={l("inboxes")}>
            <Navigation queue={q} report={() => show("report")} />
            <Resize width={layout.columns[0] ?? 190} onChange={(v) => adjust(0, v)} />
          </nav>
        )}
        <div className="sd-inbox" data-welcome={!search.case && !warning}>
          <Cases
            queue={q}
            selected={search.case}
            searchFocus={searchFocus}
            open={open}
            menu={() => show("inboxes")}
            bulk={bulk}
          />
          <Resize width={layout.columns[1] ?? 320} onChange={(v) => adjust(1, v)} />
        </div>
        {current && search.case && !warning ? (
          <CaseRoom
            key={current.externalId + ":" + current.version}
            queue={q}
            shelf={shelf}
            target={current}
            open={open}
            find={searchInput}
            newer={!!row && row.version !== current.version}
            refresh={refresh}
            focus={focus}
            details={layout.details}
            jump={(next) => {
              display(false);
              setFocus(next);
            }}
            resize={<Resize width={layout.columns[2] ?? 320} end onChange={(v) => adjust(2, v)} />}
          />
        ) : search.case && !warning ? (
          <LoadingRoom details={layout.details} back={() => open()} row={row} />
        ) : (
          <div className="sd-empty sd-room">
            <Alert value={warning} />
            {warning ? (
              <Stack>
                <Button
                  onClick={() => {
                    display(false);
                    open();
                  }}
                >
                  {l("back")}
                </Button>
                <Button onClick={() => void refresh()}>{l("retry")}</Button>
              </Stack>
            ) : (
              <div className="sd-welcome">
                <Icon name="inbox" />
                <strong>{l("noCase")}</strong>
                {first && (
                  <Button
                    size="sm"
                    icon="arrowRight"
                    onClick={() => {
                      display(false);
                      open(first);
                    }}
                  >
                    {l("firstCase")}
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
      <Alert value={error} />
      {dialog === "inboxes" && (
        <Modal title={l("inboxes")} close={() => show(undefined)} small>
          <Navigation
            queue={q}
            report={() => show("report")}
            done={() => {
              show(undefined);
              display(true);
            }}
          />
        </Modal>
      )}
      {dialog === "report" && (
        <Modal title={l("workload")} close={() => show(undefined)}>
          <Performance queue={q} />
        </Modal>
      )}
      {!q.failed && <OperationReview control={bulk} finished={() => void q.query.refetch()} />}
    </>
  );
}
function Resize({ width, onChange, end = false }: { width: number; onChange: (v: number) => void; end?: boolean }) {
  const start = useRef<number | undefined>(undefined);
  const { l } = useLabels();
  return (
    <div className={end ? "sd-handle sd-end" : "sd-handle"}>
      <Button
        variant="bare"
        aria-label={l("resize")}
        title={l("resize")}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          start.current = e.clientX;
        }}
        onPointerUp={(e) => {
          if (start.current !== undefined) onChange(width + (end ? -1 : 1) * (e.clientX - start.current));
          start.current = undefined;
        }}
        onPointerCancel={() => {
          start.current = undefined;
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            onChange(width + (e.key === "ArrowLeft" ? -20 : 20) * (end ? -1 : 1));
          }
        }}
      >
        <Icon name="grip" size={14} />
      </Button>
    </div>
  );
}
