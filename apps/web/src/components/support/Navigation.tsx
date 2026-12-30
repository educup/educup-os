import { newClientId } from "@agenteschat/client";
import type { Queue } from "@agenteschat/client/lib/support-desk";
import type { Filters, Preference, Sidebar } from "@agenteschat/client/lib/support-types";
import { Button, Disclosure, Icon, Menu, MenuItem, MenuSeparator } from "@agenteschat/ui";
import { hasRight } from "@agenteschat/ui/support-access";
import { useState } from "react";
import { Alert, Bar, Check, Choice, Line, Modal, OrderRow, useAction, useLabels } from "./common";
import { AvailabilityLink, Teammates } from "./Service";
import { ShortcutSettings } from "./ShortcutSettings";
import { viewIcons } from "./views";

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
  const [audience, restrict] = useState(value?.data.audience ?? "");
  const [shared, share] = useState(value?.shared ?? false);
  const { run, busy, error } = useAction();
  const [replace, useCurrent] = useState(false);
  const filters = replace ? q.filters : (value?.data.filters ?? q.filters);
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
                data: { name, favorite, filters, audience: shared && audience ? audience : undefined },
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
      {value && <Check title={l("applyView")} checked={replace} change={useCurrent} />}
      <Check title={l("favorite")} checked={favorite} change={fav} />
      {hasRight(q.account.policy, "publishView") && q.account.policy?.grants.includes("share") && (
        <Check title={l("sharedView")} checked={shared} change={share} />
      )}
      {shared && (
        <Choice
          label={l("viewAudience")}
          value={audience}
          items={[
            { value: "", label: l("allSupport") },
            ...(q.account.policy?.queueIds.map((id) => ({
              value: id,
              label:
                q.account.teams.find((t) => "team:" + t.id === id)?.name ||
                (id === "unassigned" ? l("unassigned") : id),
            })) ?? []),
          ]}
          change={restrict}
        />
      )}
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

const inboxes = ["mine", "sharedInbox", "mentions", "created", "all", "unassigned"] as const;
const groups = ["automation", "teams", "members", "views", "viewGroup"] as const;
const automation = ["ai", "human", "escalated"] as const;
const extra = ["unanswered", "waiting", "priority"] as const;
type Entry = (typeof inboxes)[number] | (typeof groups)[number];
type Saved = Extract<Preference, { kind: "view" }>;
const reference = (view: Saved) => view.owner + ":" + view.key;
const defaults: Sidebar = { order: [], hidden: [], folders: [] };

// Keep new entries discoverable after an upgrade, and keep inaccessible ones
// out of the operator's list even when they were visible in an earlier role.
function ordered<K extends Entry>(keys: readonly K[], sidebar: Sidebar, q: Queue) {
  const allow = (key: string) => {
    switch (key) {
      case "mine":
        return !!q.account.service || !!q.account.policy?.providerAdminId;
      case "sharedInbox":
        return q.account.shared && !!q.account.sharedAdminId;
      case "teams":
        return !!q.account.teams.length;
      case "members":
        return !!q.account.admins.length;
      default:
        return true;
    }
  };
  return [...new Set([...sidebar.order, ...keys])].filter((key): key is K => keys.some((k) => k === key) && allow(key));
}

export function Navigation({
  queue: q,
  report,
  done,
  search,
}: {
  queue: Queue;
  report: () => void;
  done?: () => void;
  search: () => void;
}) {
  const { l } = useLabels();
  const { filters: f, account } = q;
  const [edit, choose] = useState<Saved | null>();
  const [modal, open] = useState<"sidebar" | "help" | "changeShortcuts">();
  const sidebar = q.layout.sidebar ?? defaults;
  const visible = (k: Entry) => !sidebar.hidden.includes(k);
  const active = (v: Filters["view"]) => !q.activeView && f.view === v && !f.team && !f.admin && !f.owner;
  const pick = (v: Partial<Filters>) => {
    q.update({ state: f.state, sort: f.sort, ascending: f.ascending, ...v }, true);
    done?.();
  };
  const isShared = account.shared && account.sharedAdminId && f.admin === account.sharedAdminId;
  const view = (key: Filters["view"] | "sharedInbox") => {
    const common = key === "sharedInbox";
    const count = q.counts?.[key];
    return (
      <Button
        key={key}
        variant="bare"
        className="sd-nav-link"
        aria-pressed={common ? !q.activeView && f.view === "all" && !f.team && !!isShared : active(key)}
        onClick={() => pick(common ? { view: "all", admin: account.sharedAdminId } : { view: key })}
      >
        <Icon name={common ? "members" : viewIcons[key]} size={16} />
        <span>{l(key)}</span>
        {count != null && <span className="sd-total">{count}</span>}
      </Button>
    );
  };
  const saved = q.views.slice().sort((a, b) => Number(b.data.favorite) - Number(a.data.favorite));
  const grouped = new Set(sidebar.folders.flatMap((folder) => folder.views));
  const row = (v: Saved) => (
    <div className="sd-saved-view" key={reference(v)}>
      <Button
        variant="bare"
        className="sd-nav-link"
        aria-pressed={q.activeView === v}
        onClick={() => {
          q.update(v.data.filters, true, v);
          done?.();
        }}
      >
        <Icon name={v.data.favorite ? "star" : "filter"} size={16} />
        <span>{v.data.name}</span>
      </Button>
      {v.owner === q.userId && (
        <Button
          size="sm"
          iconOnly
          icon="edit"
          variant="ghost"
          aria-label={l("edit") + " · " + v.data.name}
          title={l("edit")}
          onClick={() => choose(v)}
        />
      )}
    </div>
  );
  function section(key: (typeof groups)[number]) {
    switch (key) {
      case "teams":
        return (
          <Disclosure className="sd-nav-folder" key={key} summary={l(key)} defaultOpen={!!f.team}>
            <div className="sd-nav-group">
              {account.teams.map((team) => (
                <Button
                  key={team.id}
                  variant="bare"
                  className="sd-nav-link"
                  aria-pressed={!q.activeView && f.team === "team:" + team.id}
                  onClick={() => pick({ team: "team:" + team.id, view: "all" })}
                >
                  <Icon name="members" size={16} />
                  <span>{team.name || team.id}</span>
                </Button>
              ))}
            </div>
          </Disclosure>
        );
      case "members":
        return (
          <Disclosure
            className="sd-nav-folder"
            key={key}
            summary={l(key)}
            defaultOpen={!!f.owner || (!!f.admin && !isShared)}
          >
            <div className="sd-nav-group">
              {account.service && <Teammates q={q} pick={(owner) => pick({ view: "all", owner })} />}
              {account.admins.map((person) => (
                <Button
                  key={person.id}
                  variant="bare"
                  className="sd-nav-link"
                  aria-pressed={!q.activeView && !isShared && f.admin === person.id && f.view === "all"}
                  onClick={() => pick({ admin: person.id, view: "all" })}
                >
                  <Icon name="person" size={16} />
                  <span>{person.name || person.id}</span>
                </Button>
              ))}
            </div>
          </Disclosure>
        );
      case "views":
        return (
          <Disclosure className="sd-nav-folder" key={key} summary={l("chooseViews")} defaultOpen>
            <div className="sd-nav-group">
              {account.policy?.grants.includes("tickets") && view("tickets")}
              {view("favorites")}
              {saved.filter((v) => !grouped.has(reference(v))).map(row)}
              <Button variant="bare" className="sd-nav-link" onClick={() => choose(null)}>
                <Icon name="plus" size={16} />
                <span>{l("saveView")}</span>
              </Button>
            </div>
          </Disclosure>
        );
      default: {
        const values = key === "automation" ? automation : extra;
        return (
          <Disclosure className="sd-nav-folder" key={key} summary={l(key)} defaultOpen={values.some(active)}>
            <div className="sd-nav-group">{values.map(view)}</div>
          </Disclosure>
        );
      }
    }
  }
  return (
    <>
      <div className="sd-nav-scroll">
        <div className="sd-nav-group">
          {!done && <h2>{l("inboxes")}</h2>}
          <Button
            variant="bare"
            className="sd-nav-link"
            onClick={() => {
              done?.();
              search();
            }}
          >
            <Icon name="search" size={16} />
            <span>{l("find")}</span>
          </Button>
          {ordered(inboxes, sidebar, q).filter(visible).map(view)}
          {account.service && <AvailabilityLink q={q} />}
          {(account.service || hasRight(q.account.policy, "teamReports")) && (
            <Button variant="bare" className="sd-nav-link" onClick={report}>
              <Icon name="chart" size={16} />
              <span>{l("dashboard")}</span>
            </Button>
          )}
        </div>
        {ordered(groups, sidebar, q).filter(visible).map(section)}
        {sidebar.folders.map((folder) => {
          const members = saved.filter((v) => folder.views.includes(reference(v)));
          return (
            <Disclosure className="sd-nav-folder" key={folder.name} summary={folder.name} defaultOpen>
              <div className="sd-nav-group">
                {members.map(row)}
                {!members.length && (
                  <Button size="sm" variant="ghost" onClick={() => open("sidebar")}>
                    {l("editSidebar")}
                  </Button>
                )}
              </div>
            </Disclosure>
          );
        })}
      </div>
      <div className="sd-manage">
        <Menu
          side="top"
          align="start"
          label={l("manageSidebar")}
          trigger={
            <Button size="sm" icon="sliders" variant="ghost">
              {l("manageSidebar")}
            </Button>
          }
        >
          <MenuItem icon="sidebar" onSelect={() => open("sidebar")}>
            {l("editSidebar")}
          </MenuItem>
          <MenuItem icon="plus" onSelect={() => choose(null)}>
            {l("saveView")}
          </MenuItem>
          <MenuSeparator />
          <MenuItem icon="keyboard" onSelect={() => open("help")}>
            {l("help")}
          </MenuItem>
          <MenuItem icon="sliders" onSelect={() => open("changeShortcuts")}>
            {l("changeShortcuts")}
          </MenuItem>
        </Menu>
      </div>
      {modal === "sidebar" && <SidebarEditor q={q} close={() => open(undefined)} />}
      {(modal === "help" || modal === "changeShortcuts") && (
        <ShortcutSettings q={q} edit={modal === "changeShortcuts"} close={() => open(undefined)} />
      )}
      {edit !== undefined && <ViewEditor queue={q} value={edit} close={() => choose(undefined)} />}
    </>
  );
}

function SidebarEditor({ q, close }: { q: Queue; close: () => void }) {
  const { l } = useLabels();
  const { run, busy, error } = useAction();
  const [draft, change] = useState(q.layout.sidebar ?? defaults);
  const [name, rename] = useState("");
  const [expanded, show] = useState<number>();
  const rows = (available: readonly Entry[]) => {
    const values = ordered(available, draft, q);
    const move = (i: number, step: number) => {
      const next = values.slice();
      const [key] = next.splice(i, 1);
      if (!key) return;
      next.splice(i + step, 0, key);
      change({ ...draft, order: [...next, ...draft.order.filter((id) => !values.some((v) => v === id))] });
    };
    return values.map((key, i) => {
      const title = l(key === "views" ? "chooseViews" : key);
      return (
        <OrderRow
          key={key}
          index={i}
          count={values.length}
          move={(step) => move(i, step)}
          title={title}
          checked={!draft.hidden.includes(key)}
          change={(on) =>
            change({ ...draft, hidden: on ? draft.hidden.filter((k) => k !== key) : [...draft.hidden, key] })
          }
        />
      );
    });
  };
  const nameTaken = draft.folders.some((folder) => folder.name.toLowerCase() === name.trim().toLowerCase());
  const valid = !!name.trim() && !nameTaken && draft.folders.length < 12;
  const add = () => {
    if (!valid) return;
    change({ ...draft, folders: [...draft.folders, { name: name.trim(), views: [] }] });
    show(draft.folders.length);
    rename("");
  };
  const setMember = (index: number, key: string, on: boolean) => {
    const folders = draft.folders.map((folder, i) => ({
      ...folder,
      views: i === index && on ? [...folder.views, key] : folder.views.filter((k) => k !== key),
    }));
    change({ ...draft, folders });
  };
  return (
    <Modal
      small
      title={l("editSidebar")}
      close={close}
      actions={
        <>
          <Button disabled={busy} onClick={() => change({ ...defaults, folders: draft.folders })}>
            {l("reset")}
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!!name.trim()}
            onClick={() =>
              void run(async () => {
                await q.changeLayout({ sidebar: draft });
                close();
              })
            }
          >
            {l("save")}
          </Button>
        </>
      }
    >
      <small>{l("sidebarHelp")}</small>
      <strong>{l("inboxes")}</strong>
      <div>{rows(inboxes)}</div>
      <strong>{l("folders")}</strong>
      <div>{rows(groups)}</div>
      <strong>{l("customFolders")}</strong>
      <small>{l("folderHelp")}</small>
      {draft.folders.map((folder, i) => (
        <div key={folder.name}>
          <Bar>
            <Button variant="ghost" aria-expanded={expanded === i} onClick={() => show(expanded === i ? undefined : i)}>
              {folder.name}
            </Button>
            <Button
              variant="link"
              aria-label={l("remove") + " · " + folder.name}
              onClick={() => {
                change({ ...draft, folders: draft.folders.filter((_, index) => index !== i) });
                show(undefined);
              }}
            >
              {l("remove")}
            </Button>
          </Bar>
          {expanded === i && (
            <div>
              {q.views.map((v) => (
                <Check
                  key={reference(v)}
                  title={v.data.name}
                  checked={folder.views.includes(reference(v))}
                  change={(on) => setMember(i, reference(v), on)}
                />
              ))}
              {!q.views.length && <small>{l("noSavedViews")}</small>}
            </div>
          )}
        </div>
      ))}
      {draft.folders.length < 12 && (
        <>
          <Line label={l("folderName")} limit={180} value={name} change={rename} />
          {nameTaken && <Alert value={l("duplicateFolder")} />}
          <Button variant="ghost" icon="plus" disabled={!valid} onClick={add}>
            {l("createFolder")}
          </Button>
        </>
      )}
      <Alert value={error} />
    </Modal>
  );
}
