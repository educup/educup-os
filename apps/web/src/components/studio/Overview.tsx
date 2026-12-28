import { useTeam } from "@agenteschat/client";
import {
  allowed,
  budgetWarnings,
  type Draft,
  key,
  refOf,
  type Usage,
  useJob,
  useStudioQuery,
} from "@agenteschat/client/lib/studio-data";
import type { Detail } from "@agenteschat/client/lib/studio-source";
import { Button } from "@agenteschat/ui";
import type { ComponentProps } from "react";
import { useState } from "react";
import {
  Alert,
  Bar,
  Card,
  download,
  Line,
  Modal,
  Multi,
  Nothing,
  type PageProps,
  Raw,
  Sha,
  ShareLink,
  Stack,
  State,
  Status,
  useLabels,
  ValueList,
} from "./common";
import { RepoSelect } from "./NewApp";

type Remote = {
  url: string;
  branches: { name: string; sha: string; protected: boolean }[];
  pulls: { number: number; link: string; draft: boolean; head: string; sha: string }[];
  next: number | null;
};
export default function Overview(props: PageProps) {
  const { app, c, drafts, select } = props;
  const { l, date } = useLabels();
  const people = useTeam(c.orgId).data?.people ?? [];
  const who = (id: string) => people.find((p) => p.id === id)?.name ?? id;
  const [create, show] = useState(false);
  const [selected, pick] = useState<Draft>();
  return (
    <div className="wsapp-layout">
      <Stack>
        <Card
          title={l("drafts")}
          action={
            allowed(app, "edit") && (
              <Button icon="plus" size="sm" onClick={() => show(true)}>
                {l("newDraft")}
              </Button>
            )
          }
        >
          {!drafts.length && <Nothing hint={allowed(app, "edit") ? l("newDraftHint") : undefined} />}
          {drafts.map((d) => (
            <DraftRow key={d.draftId} {...props} item={d} who={who(d.ownerId)} open={() => pick(d)} />
          ))}
        </Card>
        {allowed(app, "source") && <Repository {...props} />}
      </Stack>
      <Stack>
        <Card title={app.name}>
          {app.description && <p>{app.description}</p>}
          <ValueList
            items={[
              [l("owner"), who(app.ownerId)],
              [l("category"), app.category],
              [l("audience"), l(app.audience)],
              app.template ? [l("template"), l(app.template)] : false,
              app.backend ? [l("backend"), l(app.backend)] : false,
              [l("currentRelease"), app.releaseId ? <Sha key="release" value={app.releaseId} /> : l("notPublished")],
              [l("date"), date(app.updatedAt)],
              app.head ? [l("main"), <Sha key="head" value={app.head} />] : false,
            ]}
          />
          <Bar>
            {allowed(app, "source") && (
              <Button variant="default" size="sm" onClick={() => select("code", { draft: undefined })}>
                {l("source")}
              </Button>
            )}
            {allowed(app, "publish", "source") && (
              <Button size="sm" variant="default" onClick={() => select("versions", { draft: undefined })}>
                {l("versions")}
              </Button>
            )}
          </Bar>
        </Card>
        {allowed(app, "spend") && <UsageView {...props} />}
      </Stack>
      {create && <Create {...props} close={() => show(false)} />}
      {selected && <Share {...props} item={selected} close={() => pick(undefined)} />}
    </div>
  );
}

function DraftRow({
  item: d,
  c,
  select,
  catalog,
  open,
  who,
}: PageProps & { item: Draft; who: string; open: () => void }) {
  const { l, date } = useLabels();
  const job = useJob(c);
  const [confirm, set] = useState(false);
  const action = (state: string) =>
    void job.run(async () => {
      const args = refOf(d);
      if (state === "suspend" && d.runtime === "ready" && catalog.providers.isolatedDevelopment) {
        await c.call("work", { ...args, kind: "suspend", key: key() });
        select("logs", { draft: d.draftId });
        return;
      }
      await c.call("manage", { ...args, state });
      if (state === "submit") select("changes", { draft: d.draftId });
      if (state === "discard") select("overview", { draft: undefined });
    });
  const active = d.state !== "accepted";
  const choice = { draft: d.draftId };
  return (
    <div className="wsapp-row">
      <Stack>
        <div className="wsapp-between">
          <Bar>
            <strong>{d.title}</strong>
            <Status value={d.state} />
          </Bar>
          <small>
            {who} · {date(d.updatedAt)}
          </small>
        </div>
        <Bar>
          <small>{l("base")}</small>
          <Sha value={d.base} />
          <span>→</span>
          <Sha value={d.head} />
          {catalog.providers.isolatedDevelopment && <Status value={d.runtime} />}
        </Bar>
        {d.conflicts.length > 0 && <Raw value={d.conflicts} />}
        <Bar>
          {active && (
            <Button variant="default" size="sm" onClick={() => select("preview", choice)}>
              {l("preview")}
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => select("code", choice)}>
            {l("code")}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => select("changes", choice)}>
            {l("changes")}
          </Button>
          {d.editable && active && (
            <>
              {d.state === "active" && (
                <Button size="sm" disabled={job.busy} onClick={() => action("submit")}>
                  {l("submit")}
                </Button>
              )}
              {d.state === "submitted" && (
                <Button size="sm" disabled={job.busy} variant="ghost" onClick={() => action("withdraw")}>
                  {l("withdraw")}
                </Button>
              )}
              {d.state === "sleeping" && (
                <Button size="sm" disabled={job.busy} onClick={() => action("resume")}>
                  {l("resume")}
                </Button>
              )}
              {d.state === "active" && (
                <Button size="sm" disabled={job.busy} variant="ghost" onClick={() => action("suspend")}>
                  {l("suspend")}
                </Button>
              )}
              <Button size="sm" variant="ghost" disabled={job.busy} onClick={open}>
                {l("share")}
              </Button>
              <Button size="sm" variant="ghost" disabled={job.busy} onClick={() => set(true)}>
                {l("discard")}
              </Button>
            </>
          )}
        </Bar>
        {!confirm && <Alert value={job.error} />}
        {confirm && (
          <Modal
            title={l("discard")}
            close={() => set(false)}
            small
            actions={
              <Button disabled={job.busy} onClick={() => action("discard")}>
                {l("discard")}
              </Button>
            }
          >
            <strong>{d.title}</strong>
            <Sha value={d.head} />
            <Alert value={job.error} />
          </Modal>
        )}
      </Stack>
    </div>
  );
}

export function Create({
  app,
  c,
  select,
  close,
  branch,
}: PageProps & { close: () => void; branch?: { name: string; sha: string } }) {
  const { l } = useLabels();
  const [id] = useState(key);
  const [title, name] = useState(branch?.name ?? "");
  const job = useJob(c);
  const run = () =>
    void job.run(async () => {
      const ref = { appId: app.appId, draftId: id, title, base: app.head };
      const d = branch
        ? await c.call<Draft>("checkout", { ...ref, branch: branch.name, expected: branch.sha })
        : await c.call<Draft>("new-draft", ref);
      close();
      select(branch ? "changes" : "preview", { draft: d.draftId });
    });
  return (
    <Modal
      title={l(branch ? "fork" : "newDraft")}
      close={close}
      small
      busy={job.busy}
      actions={
        <Button disabled={job.busy || !title.trim()} onClick={run}>
          {l("create")}
        </Button>
      }
    >
      <p>{l("newDraftHint")}</p>
      <Line label={l("draftName")} value={title} limit={96} change={name} />
      <small>
        {l("base")} · <Sha value={branch?.sha ?? app.head} />
      </small>
      <Alert value={job.error} />
    </Modal>
  );
}

function Share(props: PageProps & { item: Draft; close: () => void }) {
  const { item, c, close } = props;
  const { appId, draftId } = item;
  const { l } = useLabels();
  const result = useStudioQuery<Detail>(c, "draft", { appId, draftId });
  return result.data && !result.isError ? (
    <Audience {...props} draft={result.data} />
  ) : (
    <Modal title={l("share")} close={close}>
      <State query={result} />
    </Modal>
  );
}
function Audience({ draft: d, c, close }: PageProps & { draft: Detail; close: () => void }) {
  const { l } = useLabels();
  const people = useTeam(c.orgId);
  const [filter, search] = useState("");
  const [ids, change] = useState(d.sharedWith);
  const job = useJob(c);
  const all = people.data?.people ?? [];
  const matches = all
    .filter((p) => p.id !== d.ownerId && p.name.toLocaleLowerCase().includes(filter.toLocaleLowerCase()))
    .slice(0, 40);
  const users = new Set([...ids, ...matches.map((p) => p.id)]);
  return (
    <Modal
      title={l("sharePreview")}
      close={close}
      busy={job.busy}
      actions={
        <Button
          disabled={job.busy || ids.length > 32}
          onClick={() =>
            void job.run(async () => {
              await c.call("share", { ...refOf(d), users: ids });
              close();
            })
          }
        >
          {l("save")}
        </Button>
      }
    >
      <p>{l("shareHint")}</p>
      <Bar>
        <strong>{d.title}</strong>
        <ShareLink orgId={c.orgId} to={{ app: d.appId, draft: d.draftId, view: "preview" }} />
      </Bar>
      <Line label={l("filterPeople")} value={filter} change={search} type="search" />
      <Multi
        selected={ids}
        change={change}
        items={[...users].map((id) => ({ value: id, label: all.find((p) => p.id === id)?.name ?? id }))}
      />
      <Alert value={job.error ?? people.error} />
    </Modal>
  );
}
function UsageView({ app, c, select, catalog }: PageProps) {
  const { l, money } = useLabels();
  const query = useStudioQuery<Usage>(c, "usage", { appId: app.appId }, { poll: 60000 });
  const data = query.data;
  const paid = Object.values(catalog.providers.rates).some((rate) => rate > 0);
  return (
    <Card
      title={l("usage")}
      action={
        <Button variant="ghost" size="sm" onClick={() => select("logs")}>
          {l("logs")}
        </Button>
      }
    >
      {!data || query.isError ? (
        <State query={query} />
      ) : (
        <>
          {budgetWarnings(data).map((key) => (
            <Alert key={key} value={l(key)} />
          ))}
          {paid &&
            (data.workspaceAlert === "disabled" ? (
              <p>{l("workspaceNoBudget")}</p>
            ) : data.appAlert === "disabled" ? (
              <>
                <p>{l("appNoBudget")}</p>
                {allowed(app, "access") && (
                  <Button size="sm" variant="ghost" onClick={() => select("access")}>
                    {l("access")}
                  </Button>
                )}
              </>
            ) : null)}
          <meter
            min="0"
            max={Math.max(1, data.appCap)}
            value={Math.min(data.app, Math.max(1, data.appCap))}
            aria-label={l("usage")}
          />
          <ValueList
            items={[
              [l("usage"), money(data.app)],
              [l("reserved"), money(data.reserved)],
              [l("cap"), money(data.appCap)],
              [l("workspace"), money(data.workspace) + " / " + money(data.workspaceCap)],
            ]}
          />
          {paid && <p>{l("usageHint")}</p>}
        </>
      )}
    </Card>
  );
}
function Repository(home: PageProps) {
  const { c, app, catalog } = home;
  const { appId, source, head } = app;
  const { l } = useLabels();
  const job = useJob(c);
  const [page, go] = useState(1),
    [show, view] = useState(false);
  const [branch, select] = useState<Remote["branches"][number]>();
  const [setup, configure] = useState<"provision" | "connect">();
  const canConfigure = allowed(app, "configure");
  const linked = !!source?.repository;
  const branches = useStudioQuery<Remote>(c, "branches", { appId, page }, { enabled: linked && show });
  const [target, set] = useState({
    installationId: catalog.repository?.installationId ?? "",
    repository: (catalog.repository?.owner ?? "") + "/",
    branch: "main",
  });
  const [inspection, inspect] = useState<ComponentProps<typeof RepoSelect>["inspection"]>();
  const save = (bundle: boolean) =>
    void job.run(async () => {
      const data = await c.call<{ archive?: string; base64?: string; fileName?: string }>(
        bundle ? "bundle" : "download",
        bundle ? { appId } : { appId, revision: head },
      );
      const raw = atob(data.archive ?? data.base64 ?? "");
      download(
        data.fileName ?? appId + ".zip",
        Uint8Array.from(raw, (x) => x.charCodeAt(0)),
        "application/octet-stream",
      );
    }, false);
  return (
    <Card title={l("repository")} action={app.repositoryStatus && <Status value={app.repositoryStatus} />}>
      {linked && source ? (
        <>
          <a href={"https://github.com/" + source.repository} rel="noreferrer" target="_blank">
            {source.repository}
          </a>
          <Bar>
            <code>{source.branch}</code>
            <Sha value={source.gitSha} />
            <Button size="sm" variant="ghost" onClick={() => view(!show)}>
              {l("branches")}
            </Button>
          </Bar>
          {show &&
            (!branches.data || branches.isError ? (
              <State query={branches} />
            ) : (
              <>
                {branches.data.branches.map((b) => (
                  <div className="wsapp-between" key={b.name}>
                    <code>{b.name}</code>
                    <Sha value={b.sha} />
                    {allowed(app, "edit") && (
                      <Button size="sm" variant="ghost" onClick={() => select(b)}>
                        {l("fork")}
                      </Button>
                    )}
                  </div>
                ))}
                {branches.data.pulls.map((p) => (
                  <a key={p.number} target="_blank" rel="noreferrer" href={p.link}>
                    #{p.number} · {p.head}
                  </a>
                ))}
                <Bar>
                  {page > 1 && (
                    <Button variant="ghost" onClick={() => go(page - 1)}>
                      {l("previous")}
                    </Button>
                  )}
                  {branches.data.next && (
                    <Button variant="ghost" onClick={() => go(page + 1)}>
                      {l("next")}
                    </Button>
                  )}
                </Bar>
              </>
            ))}
        </>
      ) : (
        <p>{l("localProject")}</p>
      )}
      <Bar>
        <Button size="sm" variant="default" disabled={job.busy} onClick={() => save(false)}>
          {l("export")}
        </Button>
        {linked && canConfigure && (
          <Button size="sm" variant="default" disabled={job.busy} onClick={() => save(true)}>
            {l("historyExport")}
          </Button>
        )}
        {!linked && canConfigure && catalog.repository && catalog.providers.github && (
          <>
            <Button size="sm" variant="default" onClick={() => configure("provision")}>
              {l("provision")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => configure("connect")}>
              {l("maintain")}
            </Button>
          </>
        )}
      </Bar>
      {!setup && <Alert value={job.error} />}
      {branch && <Create {...home} branch={branch} close={() => select(undefined)} />}
      {setup && (
        <Modal
          title={l(setup === "connect" ? "maintain" : "provision")}
          close={() => configure(undefined)}
          busy={job.busy}
          actions={
            <Button
              disabled={job.busy || (setup === "connect" && !inspection)}
              onClick={() =>
                void job.run(async () => {
                  if (setup === "connect")
                    await c.call("repository-link", {
                      ...target,
                      appId,
                      expected: app.revision,
                      head,
                      confirmation: inspection?.confirmation,
                    });
                  else await c.call("repository-create", { appId, head });
                  configure(undefined);
                })
              }
            >
              {l("confirm")}
            </Button>
          }
        >
          {setup === "connect" ? (
            <RepoSelect
              home={home}
              target={target}
              set={(v) => {
                set(v);
                inspect(undefined);
              }}
              inspection={inspection}
              review={inspect}
            />
          ) : (
            <code>
              {catalog.repository?.owner}/app-{appId}
            </code>
          )}
          <Alert value={job.error} />
        </Modal>
      )}
    </Card>
  );
}
