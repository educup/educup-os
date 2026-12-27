import {
  allowed,
  type Job,
  key,
  type Ledger,
  useJob,
  useStudioQuery,
  type Version,
} from "@agenteschat/client/lib/studio-data";
import { Button, Disclosure } from "@agenteschat/ui";
import { useState } from "react";
import { ComparisonView } from "./Changes";
import {
  Alert,
  Bar,
  Card,
  Modal,
  Nothing,
  type PageProps,
  Pages,
  Raw,
  Sha,
  Stack,
  State,
  Status,
  useLabels,
  ValueList,
} from "./common";

type Request = { version: string; target?: string; expected: string | null; key: string };
export default function Versions({ app, c, select }: PageProps) {
  const { l, date, money, word } = useLabels();
  const { appId } = app;
  const [offset, set] = useState(0);
  const list = useStudioQuery<Ledger>(c, "releases", { appId, offset }, { poll: 12000 });
  const data = list.data;
  const act = useJob(c);
  const [request, stage] = useState<Request>();
  const [withdraw, expose] = useState<string>();
  const [decision, decide] = useState<Job>();
  const [compare, show] = useState<{ before: string; after: string }>();
  if (!data || list.isError) return <State query={list} />;
  const may = allowed(app, "publish"),
    source = allowed(app, "source");
  const close = () => {
    expose(undefined);
    stage(undefined);
    decide(undefined);
    act.reset();
  };
  const send = () =>
    void act.run(async () => {
      if (!request) return;
      await c.call("publish", { ...request, appId });
      close();
      set(0);
    });
  const approve = (approve: boolean) =>
    void act.run(async () => {
      if (!decision) return;
      await c.call("publication", { appId, id: decision.jobId, approval: decision.approval, approve });
      close();
      set(0);
    });
  const info = (r: Version) => (
    <>
      <Bar>
        <Sha value={r.sha} />
        <small>{date(r.createdAt)}</small>
      </Bar>
      <small>{r.actorId}</small>
      <small>
        {l("digest")} · <Sha value={r.digest} />
      </small>
    </>
  );
  const actions = (r: Version, target?: string) => (
    <Bar>
      {source && app.head && app.head !== r.sha && (
        <Button size="sm" variant="ghost" onClick={() => show({ before: r.sha, after: app.head ?? "" })}>
          {l("compare")}
        </Button>
      )}
      {(target
        ? may && data.active && target !== data.active
        : allowed(app, "edit", "publish") && app.head === r.sha) && (
        <Button
          size="sm"
          variant="default"
          onClick={() => stage({ expected: data.active, version: r.sha, key: key(), target })}
        >
          {l(target ? "rollback" : "requestPublish")}
        </Button>
      )}
    </Bar>
  );
  return (
    <Stack>
      <div className="wsapp-between">
        <Bar>
          <strong>{l("currentRelease")}</strong>
          {data.active ? <Sha value={data.active} /> : <Status value="notPublished" />}
        </Bar>
        <Bar>
          {may && data.active && (
            <Button size="sm" variant="ghost" onClick={() => data.active && expose(data.active)}>
              {l("unpublish")}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => void list.refetch()}>
            {l("refresh")}
          </Button>
        </Bar>
      </div>
      <div className="wsapp-layout">
        <Stack>
          <Card title={l("requests")}>
            {!data.jobs.length && <Nothing hint={l("versionsHint")} />}
            {data.jobs.map((j) => (
              <div className="wsapp-row" key={j.jobId}>
                <Stack>
                  <div className="wsapp-between">
                    <Bar>
                      <strong>{word(j.kind)}</strong>
                      <Sha value={j.version} />
                      <Status value={j.state} />
                    </Bar>
                    <small>{date(j.updatedAt)}</small>
                  </div>
                  <div className="wsapp-between">
                    <small>
                      {l("estimate")} · {money(j.estimatedCents)}
                    </small>
                    <Bar>
                      {j.state === "approval" && may && (
                        <Button size="sm" onClick={() => decide(j)}>
                          {l("review")}
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => select("logs", { draft: undefined })}>
                        {l("logs")}
                      </Button>
                    </Bar>
                  </div>
                  {j.code && <code>{j.code}</code>}
                </Stack>
              </div>
            ))}
          </Card>
          <Card title={l("releases")}>
            {!data.releases.length && <small>{l("notPublished")}</small>}
            {data.releases.map((r) => (
              <div className="wsapp-row" key={r.id}>
                <Stack>
                  <div className="wsapp-between">
                    <Bar>
                      <Sha value={r.id} />
                      {r.id === data.active && <Status value="active" />}
                      {r.restored && <Status value="rollback" />}
                    </Bar>
                    {actions(r, r.id)}
                  </div>
                  {info(r)}
                  {r.verified && <Status value="verified" />}
                  {(r.build || r.deployment || r.schemaRevision || r.functions) && (
                    <Disclosure summary={l("infrastructure")}>
                      <Raw
                        value={{
                          build: r.build,
                          deployment: r.deployment,
                          origin: r.origin,
                          schemaRevision: r.schemaRevision,
                          schemaSource: r.schemaSource,
                          functions: r.functions,
                        }}
                      />
                    </Disclosure>
                  )}
                </Stack>
              </div>
            ))}
          </Card>
        </Stack>
        <Card title={l("candidates")}>
          {!data.versions.length && <Nothing hint={l("versionsHint")} />}
          {data.versions.map((v) => (
            <div className="wsapp-row" key={v.sha}>
              <Stack>
                {info(v)}
                {actions(v)}
              </Stack>
            </div>
          ))}
        </Card>
      </div>
      <Pages offset={offset} next={data.next} set={set} />
      {withdraw && (
        <Modal
          title={l("unpublish")}
          close={close}
          busy={act.busy}
          actions={
            <Button
              disabled={act.busy || withdraw !== data.active}
              onClick={() =>
                void act.run(async () => {
                  await c.call("unpublish", { appId, expected: withdraw });
                  close();
                })
              }
            >
              {l("unpublish")}
            </Button>
          }
        >
          <p>{l("withdrawHint")}</p>
          <code>{withdraw}</code>
          <Alert value={act.error} />
        </Modal>
      )}
      {request && (
        <Modal
          title={l(request.target ? "rollback" : "requestPublish")}
          busy={act.busy}
          close={close}
          actions={
            <Button onClick={send} disabled={act.busy || request.expected !== data.active}>
              {l("request")}
            </Button>
          }
        >
          <p>{l(request.target ? "rollbackHint" : "publishHint")}</p>
          <ValueList
            items={[
              [l("version"), request.version],
              [l("prior"), request.expected],
              [l("production"), request.target ?? app.name],
            ]}
          />
          {request.expected !== data.active && <Alert value={l("stale")} />}
          <Alert value={act.error} />
        </Modal>
      )}
      {decision && (
        <Modal
          title={word(decision.kind) + " · " + app.name}
          close={close}
          busy={act.busy}
          actions={
            <>
              <Button variant="ghost" disabled={act.busy} onClick={() => approve(false)}>
                {l("reject")}
              </Button>
              <Button
                disabled={
                  act.busy || (!!decision.estimatedCents && !allowed(app, "spend")) || data.active !== decision.previous
                }
                onClick={() => approve(true)}
              >
                {l(decision.restored ? "rollback" : "publishNow")}
              </Button>
            </>
          }
        >
          <p>{l(decision.restored ? "rollbackHint" : "productionHint")}</p>
          <ValueList
            items={[
              [l("version"), decision.version],
              [l("digest"), decision.digest],
              [l("prior"), decision.previous],
              [l("estimate"), money(decision.estimatedCents)],
              [l("migrations"), decision.additions?.join(", ") || l("none")],
            ]}
          />
          {data.active !== decision.previous && <Alert value={l("stale")} />}
          <Alert value={act.error} />
        </Modal>
      )}
      {compare && (
        <Modal title={l("compare")} close={() => show(undefined)}>
          <ComparisonView c={c} appId={appId} {...compare} />
        </Modal>
      )}
    </Stack>
  );
}
