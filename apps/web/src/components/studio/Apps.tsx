import { useAuthConfig } from "@agenteschat/client";
import {
  allowed,
  type Catalog,
  type Client,
  canManage,
  type Draft,
  type Filter,
  filters,
  milestones,
  panelsFor,
  publicationProgress,
  type RecordApp,
  useJob,
  useStudio,
  useStudioQuery,
} from "@agenteschat/client/lib/studio-data";
import { Button, Icon, Input, Select } from "@agenteschat/ui";
import { lazy, Suspense, useDeferredValue, useState } from "react";
import { useOrg } from "@/components/org-context";
import { usePageTitle } from "@/lib/page-title";
import {
  Alert,
  Bar,
  Busy,
  Card,
  external,
  type Home,
  type LocationProps,
  Mark,
  Modal,
  Nothing,
  type PageProps,
  Pages,
  Sha,
  ShareLink,
  Stack,
  State,
  Status,
  useLabels,
} from "./common";
import "./studio.css";

const NewApp = lazy(() => import("./NewApp"));
const Policy = lazy(() => import("./Policy"));
const Overview = lazy(() => import("./Overview"));
const Run = lazy(() => import("./Run"));
const Source = lazy(() => import("./Source"));
const Changes = lazy(() => import("./Changes"));
const Versions = lazy(() => import("./Versions"));
const Services = lazy(() => import("./Services"));
const Activity = lazy(() => import("./Activity"));
const Tools = lazy(() => import("./Tools"));
const Access = lazy(() => import("./Access"));

function Tabs<T extends string>({
  label,
  current,
  items,
  change,
}: {
  label: string;
  current: T;
  items: readonly T[];
  change: (v: T) => void;
}) {
  const { word } = useLabels();
  return (
    <>
      <nav className="wsapp-tabs" aria-label={label}>
        {items.map((item) => (
          <Button
            variant="bare"
            type="button"
            key={item}
            aria-current={current === item ? "page" : undefined}
            onClick={() => change(item)}
          >
            {word(item)}
          </Button>
        ))}
      </nav>
      <div className="wsapp-sections">
        <Select
          aria-label={label}
          placeholder={label}
          value={current}
          options={items.map((item) => ({ value: item, label: word(item) }))}
          onValueChange={(value) => {
            const item = items.find((i) => i === value);
            if (item) change(item);
          }}
        />
      </div>
    </>
  );
}
export default function Apps(props: LocationProps) {
  const { org, me } = useOrg();
  const { l } = useLabels();
  usePageTitle([l("title")]);
  const config = useAuthConfig();
  const c = useStudio(org.id, me.user.id);
  return (
    <div className="wsapp-root" key={org.id + ":" + me.user.id}>
      <Suspense fallback={<Busy />}>
        {config.isPending ? (
          <Busy />
        ) : !config.data?.workspaceApps ? (
          <Nothing title={l("disabled")} />
        ) : props.search.app ? (
          <Single {...props} c={c} id={props.search.app} key={props.search.app} />
        ) : (
          <Library {...props} c={c} key={props.search.filter} />
        )}
      </Suspense>
    </div>
  );
}
function Library({ c, search, go }: LocationProps & { c: Client }) {
  const { l } = useLabels();
  const [term, setTerm] = useState(""),
    [offset, setOffset] = useState(0),
    [modal, setModal] = useState<"new">();
  const query = useDeferredValue(term.trim());
  const filter = search.filter ?? "all";
  const list = useStudioQuery<Catalog>(c, "catalog", { filter, offset, query, limit: 24 });
  const data = list.isError ? undefined : list.data;
  const change = (filter: Filter) => go({ filter });
  const create = data && (data.canCreate || data.manageLinks);
  const launch = create && (
    <Button variant="primary" icon="plus" onClick={() => setModal("new")}>
      {l("newApp")}
    </Button>
  );
  return (
    <>
      <header className="wsapp-header">
        <div className="wsapp-between">
          <Bar>
            <Icon name="apps" />
            <h1>{l("title")}</h1>
          </Bar>
          <Bar>
            {data && (data.policy || data.manageLinks) && (
              <Button variant="ghost" onClick={() => go({ ...search, settings: "workspace" })}>
                {l("policy")}
              </Button>
            )}
            {launch}
          </Bar>
        </div>
        <div className="wsapp-between">
          <Tabs
            label={l("title")}
            current={filter}
            items={filter === "pinned" ? [...filters, "pinned"] : filters}
            change={change}
          />
          <Input
            type="search"
            className="wsapp-find"
            aria-label={l("find")}
            maxLength={96}
            placeholder={l("find")}
            value={term}
            onChange={(e) => {
              setTerm(e.target.value);
              setOffset(0);
            }}
          />
        </div>
      </header>
      <div className="wsapp-scroll">
        <div className="wsapp-width">
          <Stack>
            {!data ? (
              <State query={list} />
            ) : !data.items.length ? (
              <Nothing title={l("nothing")} hint={l(term ? "noMatches" : "emptyCatalog")}>
                {term ? (
                  <Button
                    onClick={() => {
                      setTerm("");
                      setOffset(0);
                    }}
                  >
                    {l("catalog")}
                  </Button>
                ) : filter !== "all" ? (
                  <Button onClick={() => change("all")}>{l("catalog")}</Button>
                ) : null}
              </Nothing>
            ) : (
              <div className="wsapp-grid">
                {data.items.map((app) => (
                  <Tile key={app.appId} app={app} c={c} go={(to) => go({ filter, ...to })} />
                ))}
              </div>
            )}
            <Pages offset={offset} next={data?.next} step={24} set={setOffset} />
          </Stack>
        </div>
      </div>
      {data && modal === "new" && <NewApp {...{ c, search, go, catalog: data }} close={() => setModal(undefined)} />}
      {data && (data.policy || data.manageLinks) && search.settings === "workspace" && (
        <Policy {...{ c, search, go, catalog: data }} close={() => go({ ...search, settings: undefined }, true)} />
      )}
    </>
  );
}
function Options({ app, c, manage }: { app: RecordApp; c: Client; manage?: () => void }) {
  const { l } = useLabels();
  const job = useJob(c);
  const mark = (field: "favorite" | "pinned") =>
    void job.run(() => c.call("prefer", { appId: app.appId, [field]: !app[field] }));
  return (
    <>
      <Bar>
        <Button
          variant="bare"
          type="button"
          disabled={job.busy}
          className="wsapp-icon"
          aria-pressed={!!app.favorite}
          title={l(app.favorite ? "unfavorite" : "favorite")}
          aria-label={l(app.favorite ? "unfavorite" : "favorite")}
          onClick={() => mark("favorite")}
        >
          <Icon name="star" />
        </Button>
        <Button
          variant="bare"
          type="button"
          disabled={job.busy}
          className="wsapp-icon"
          aria-pressed={!!app.pinned}
          title={l(app.pinned ? "unpin" : "pin")}
          aria-label={l(app.pinned ? "unpin" : "pin")}
          onClick={() => mark("pinned")}
        >
          <Icon name="pin" />
        </Button>
        <ShareLink orgId={c.orgId} to={{ app: app.appId }} />
        {manage && canManage(app) && (
          <Button size="sm" variant="ghost" onClick={manage}>
            {l("manage")}
          </Button>
        )}
      </Bar>
      <Alert value={job.error} />
    </>
  );
}
function Tile({ app, c, go }: { app: RecordApp; c: Client; go: LocationProps["go"] }) {
  const { l } = useLabels();
  const open = () => go({ app: app.appId });
  const manage = () => go({ app: app.appId, view: "overview" });
  return (
    <article className="wsapp-tile">
      <Button variant="bare" type="button" className="wsapp-primary" onClick={open}>
        <Mark app={app} />
        <span>
          <strong className="wsapp-name">{app.name}</strong>
          <small>
            {app.category} · {l(app.audience)}
          </small>
        </span>
      </Button>
      <p className="wsapp-description">
        {app.description || l(app.kind === "link" ? "link" : app.releaseId ? "live" : "notPublished")}
      </p>
      <div className="wsapp-between">
        <Options app={app} c={c} />
        <Bar>
          {canManage(app) && app.releaseId && (
            <Button size="sm" variant="ghost" onClick={manage}>
              {l("manage")}
            </Button>
          )}
          <Button size="sm" variant="default" onClick={open}>
            {l(app.kind === "managed" && (!app.releaseId || !allowed(app, "run")) ? "manage" : "open")}
          </Button>
        </Bar>
      </div>
    </article>
  );
}
function Single(props: LocationProps & { c: Client; id: string }) {
  const { c, search, go, id } = props;
  const { l } = useLabels();
  const one = useStudioQuery<Catalog>(c, "catalog", { appId: id }, { poll: 60000 });
  const back = () => go({ filter: search.filter });
  const app = one.data?.items[0];
  if (one.isError || (!one.isPending && !app))
    return (
      <Nothing title={l("missing")}>
        <Bar>
          <Button onClick={back}>{l("catalog")}</Button>
          <Button variant="ghost" onClick={() => void one.refetch()}>
            {l("retry")}
          </Button>
        </Bar>
      </Nothing>
    );
  if (!one.data || !app) return <Busy />;
  const home = { ...props, catalog: one.data };
  if (app.kind === "link") return <Site {...home} app={app} back={back} />;
  const manage = () => go({ ...search, standalone: undefined, view: "overview" });
  const inApp = (!search.view || search.view === "run") && app.releaseId && allowed(app, "run");
  if (inApp)
    return (
      <Run
        {...home}
        app={app}
        back={back}
        actions={
          <>
            <Options app={app} c={c} manage={manage} />
            <Button size="sm" variant="ghost" onClick={() => go({ app: id, view: "tools", filter: search.filter })}>
              {l("tools")}
            </Button>
          </>
        }
      />
    );
  if (!canManage(app) && !(search.view === "tools" && allowed(app, "run")))
    return (
      <Nothing title={l(app.releaseId ? "missing" : "notPublished")}>
        <Button onClick={back}>{l("catalog")}</Button>
      </Nothing>
    );
  return <Manage {...home} entry={app} back={back} />;
}
function Site({ app, c, back }: Home & { app: RecordApp; back: () => void }) {
  const { l } = useLabels();
  const job = useJob(c);
  const [confirm, set] = useState(false);
  return (
    <div className="wsapp-scroll">
      <div className="wsapp-small">
        <Card title={app.name} action={<Mark app={app} />}>
          <p>{l("siteHint")}</p>
          <code>{app.url}</code>
          <Options c={c} app={app} />
          <Bar>
            <Button variant="ghost" onClick={back}>
              {l("back")}
            </Button>
            {allowed(app, "archive") && (
              <Button variant="ghost" onClick={() => set(true)}>
                {l("archive")}
              </Button>
            )}
            <Button
              disabled={job.busy}
              onClick={() =>
                void job.run(async () => {
                  if (app.url) {
                    external(app.url);
                    await c.call("prefer", { appId: app.appId, opened: true });
                  }
                })
              }
            >
              {l("open")}
            </Button>
          </Bar>
          {!confirm && <Alert value={job.error} />}
          {confirm && (
            <Modal
              title={l("archive")}
              small
              close={() => set(false)}
              actions={
                <Button
                  disabled={job.busy}
                  onClick={() =>
                    void job.run(async () => {
                      await c.api.studioUnlink(c.orgId, app.appId);
                      back();
                    })
                  }
                >
                  {l("archive")}
                </Button>
              }
            >
              <p>{l("archiveHint")}</p>
              <Alert value={job.error} />
            </Modal>
          )}
        </Card>
      </div>
    </div>
  );
}
function Manage(home: Home & { entry: RecordApp; back: () => void }) {
  const { c, search, go, entry, back } = home;
  const { l } = useLabels();
  const appId = entry.appId;
  const info = useStudioQuery<RecordApp>(c, "context", { appId }, { poll: 30000 });
  const app = info.data;
  const query = useStudioQuery<Draft[]>(
    c,
    "drafts",
    { appId },
    { enabled: !!app && allowed(app, "source"), poll: 15000 },
  );
  if (info.isError || !app) return <State query={info} />;
  const drafts = query.isError ? [] : (query.data ?? []);
  const draft = drafts.find((d) => d.draftId === search.draft);
  const tabs = canManage(app) ? panelsFor(app) : ["tools" as const];
  const view = search.view && search.view !== "run" && tabs.includes(search.view) ? search.view : "overview";
  const props: PageProps = {
    ...home,
    app,
    draft,
    drafts,
    select: (panel, params) => go({ app: appId, filter: search.filter, view: panel, draft: search.draft, ...params }),
  };
  const renderer = {
    overview: Overview,
    code: Source,
    changes: Changes,
    versions: Versions,
    infrastructure: Services,
    logs: Activity,
    tools: Tools,
    access: Access,
    preview: Run,
  };
  const Panel = renderer[view];
  const revision = draft?.head ?? app.head;
  const step = !search.draft || draft ? publicationProgress(app, c.userId, draft) : undefined;
  const display = !!search.draft && !draft && ["preview", "code", "changes"].includes(view);
  return (
    <>
      <header className="wsapp-header">
        <div className="wsapp-between">
          <Bar>
            <Button variant="ghost" size="sm" onClick={back}>
              {l("title")}
            </Button>
            <span aria-hidden="true">/</span>
            <Mark app={app} />
            <h1>{app.name}</h1>
            {!step && <Status value={draft ? "draft" : app.releaseId ? "production" : "unready"} />}
            {revision && view !== "preview" && <Sha value={revision} />}
          </Bar>
          <Bar>
            <ShareLink orgId={c.orgId} to={search} />
            {app.releaseId && allowed(app, "run") && (
              <Button size="sm" onClick={() => go({ app: appId, filter: search.filter })}>
                {l("open")}
              </Button>
            )}
          </Bar>
        </div>
        {step && (
          <div className="wsapp-between">
            <ol className="wsapp-progress" aria-label={l("publishSteps")}>
              {milestones.map((key, i) => (
                <li
                  key={key}
                  aria-current={key === step.stage ? "step" : undefined}
                  data-past={i < milestones.indexOf(step.stage)}
                >
                  {i > 0 && <span aria-hidden="true">›</span>}
                  {l(key)}
                </li>
              ))}
            </ol>
            {"target" in step && (
              <Bar>
                {step.hint && <small>{l(step.hint)}</small>}
                {step.target !== view && (
                  <Button size="sm" variant="default" onClick={() => props.select(step.target)}>
                    {l(step.label)}
                  </Button>
                )}
              </Bar>
            )}
          </div>
        )}
        <Tabs label={l("manageApp")} current={view} items={tabs} change={props.select} />
      </header>
      <div className={"wsapp-scroll" + (view === "preview" ? " wsapp-fill" : "")} key={view + ":" + search.draft}>
        <div className="wsapp-width">
          <Suspense fallback={<Busy />}>
            {display ? (
              query.isPending ? (
                <Busy />
              ) : (
                <Nothing title={l("missing")}>
                  <Button onClick={() => props.select("overview", { draft: undefined })}>{l("overview")}</Button>
                </Nothing>
              )
            ) : query.isError && allowed(app, "source") && ["overview", "code", "changes"].includes(view) ? (
              <State query={query} />
            ) : (
              <Panel {...props} />
            )}
          </Suspense>
        </div>
      </div>
    </>
  );
}
