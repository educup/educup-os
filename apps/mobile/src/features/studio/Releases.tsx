import { useTeam } from "@agenteschat/client";
import {
  allowed,
  budgetWarnings,
  changedDecision,
  type Job,
  key,
  type Ledger,
  type Page,
  type Usage,
  useJob,
  useStudioQuery,
} from "@agenteschat/client/lib/studio-data";
import { useDeferredValue, useState } from "react";
import { Button, GroupedList, GroupedRow } from "@/ui";
import {
  type AppPage,
  Body,
  Browser,
  Choice,
  Field,
  Form,
  Heading,
  Hint,
  join,
  Notice,
  Pages,
  Raw,
  Stack,
  State,
  short,
  useLabels,
} from "./common";
import { DraftChoice } from "./Drafts";
import { Differences } from "./Source";

type Request = { version: string; expected: string | null; key: string; target?: string };
type Action =
  | { kind: "publish"; request: Request }
  | { kind: "unpublish"; expected: string }
  | { kind: "approve"; job: Job };
export function Releases(p: AppPage) {
  const { c, app, select } = p;
  const { appId } = app;
  const { l, time, money, word } = useLabels();
  const team = useTeam(c.orgId);
  const actor = (id: string) => team.data?.people.find((p) => p.id === id)?.name ?? id;
  const [offset, page] = useState(0),
    [action, stage] = useState<Action>(),
    [compare, view] = useState<string>();
  const list = useStudioQuery<Ledger>(c, "releases", { appId, offset }, { poll: 16000 });
  const job = useJob(c);
  const data = list.data;
  if (!data || list.isError) return <State query={list} />;
  const may = allowed(app, "publish"),
    source = allowed(app, "source");
  const close = () => {
    job.reset();
    stage(undefined);
  };
  const send = (approve: boolean) =>
    void job.run(async () => {
      if (!action || stale) return;
      if (action.kind === "publish") await c.call("publish", { appId, ...action.request });
      else if (action.kind === "unpublish") await c.call("unpublish", { appId, expected: action.expected });
      else await c.call("publication", { appId, id: action.job.jobId, approval: action.job.approval, approve });
      close();
      page(0);
    });
  const actions = (sha: string, target?: string) => (
    <>
      {source && app.head && app.head !== sha && (
        <Button variant="text" label={l("compare")} onPress={() => view(sha)} />
      )}
      {(target
        ? may && data.active && target !== data.active
        : allowed(app, "edit", "publish") && app.head === sha) && (
        <Button
          variant="secondary"
          label={l(target ? "rollback" : "requestPublish")}
          onPress={() =>
            stage({ kind: "publish", request: { expected: data.active, version: sha, key: key(), target } })
          }
        />
      )}
    </>
  );
  const expected =
    action?.kind === "publish"
      ? action.request.expected
      : action?.kind === "unpublish"
        ? action.expected
        : action?.job.previous;
  const decision = action?.kind === "approve" ? action.job : undefined;
  const stale =
    data.active !== expected ||
    (decision
      ? changedDecision(data, decision)
      : action?.kind === "publish" && !action.request.target && action.request.version !== app.head);
  const target = action?.kind === "publish" ? action.request.target : decision?.restored;
  return (
    <Stack>
      <Heading>{l("currentRelease")}</Heading>
      <Body>{data.active ?? l("notPublished")}</Body>
      {may && data.active && (
        <Button
          label={l("unpublish")}
          variant="secondary"
          onPress={() => data.active && stage({ kind: "unpublish", expected: data.active })}
        />
      )}
      <Heading>{l("requests")}</Heading>
      {!data.jobs.length && <Hint>{l("versionsHint")}</Hint>}
      {data.jobs.map((j) => (
        <Stack key={j.jobId}>
          <Body>{join(word(j.kind), short(j.version), word(j.state))}</Body>
          <Hint>{join(time(j.updatedAt), money(j.estimatedCents), j.code)}</Hint>
          {j.state === "approval" && may && (
            <Button label={l("review")} variant="primary" onPress={() => stage({ kind: "approve", job: j })} />
          )}
        </Stack>
      ))}
      <Button label={l("logs")} variant="text" onPress={() => select("logs", { draft: undefined })} />
      <Heading>{l("releases")}</Heading>
      {data.releases.map((r) => (
        <Stack key={r.id}>
          <Body>{join(short(r.id), short(r.sha), r.id === data.active && l("production"))}</Body>
          <Hint>{join(time(r.createdAt), actor(r.actorId), r.origin, r.deployment, r.build)}</Hint>
          <Hint>{join(l("digest"), r.digest)}</Hint>
          {actions(r.sha, r.id)}
        </Stack>
      ))}
      <Heading>{l("versions")}</Heading>
      {data.versions.map((v) => (
        <Stack key={v.sha}>
          <Body>{join(short(v.sha), time(v.createdAt))}</Body>
          <Hint>{join(actor(v.actorId), l("digest"), v.digest)}</Hint>
          {actions(v.sha)}
        </Stack>
      ))}
      <Pages offset={offset} next={data.next} set={page} step={50} />
      {compare && app.head && (
        <Form title={l("compare")} close={() => view(undefined)}>
          <Differences p={p} before={compare} after={app.head} />
        </Form>
      )}
      {action && (
        <Form
          title={
            action.kind === "approve"
              ? word(action.job.kind)
              : l(action.kind === "unpublish" ? "unpublish" : target ? "rollback" : "requestPublish")
          }
          close={close}
        >
          <Heading>{app.name}</Heading>
          <Hint>
            {l(
              action.kind === "unpublish"
                ? "withdrawHint"
                : target
                  ? "rollbackHint"
                  : decision
                    ? "productionHint"
                    : "publishHint",
            )}
          </Hint>
          <Body>{join(l("audience"), word(app.audience))}</Body>
          <Body>{join(l("prior"), expected ?? l("notPublished"))}</Body>
          {action.kind === "publish" && p.catalog.providers.internalOnly && (
            <Hint>{join(l("estimate"), money(0))}</Hint>
          )}
          {action.kind === "publish" && <Body>{join(l("version"), action.request.version)}</Body>}
          {target && <Body>{join(l("rollback"), target)}</Body>}
          {decision && (
            <>
              <Body>{join(l("version"), decision.version)}</Body>
              <Body>{join(l("digest"), decision.digest)}</Body>
              <Body>{join(l("migrations"), decision.additions?.join(", ") || l("none"))}</Body>
              <Heading>{join(l("estimate"), money(decision.estimatedCents))}</Heading>
              <Button label={l("reject")} variant="text" disabled={job.busy || stale} onPress={() => send(false)} />
            </>
          )}
          {stale ? <Hint>{l("reviewChanged")}</Hint> : <Notice reason={job.error} />}
          <Button
            label={l(
              action.kind === "unpublish" ? "unpublish" : decision ? (target ? "rollback" : "publishNow") : "request",
            )}
            variant="primary"
            disabled={stale || job.busy || (!!decision?.estimatedCents && !allowed(app, "spend"))}
            onPress={() => send(true)}
          />
        </Form>
      )}
    </Stack>
  );
}
type Log = Job & { region?: string; actorId: string; diagnostic?: string; expiresAt?: string };
function Budget({ app, c, catalog }: AppPage) {
  const { l, money } = useLabels();
  const query = useStudioQuery<Usage>(c, "usage", { appId: app.appId }, { poll: 60000 });
  const data = query.data;
  if (query.isError) return <Notice reason={query.error} />;
  if (!data) return null;
  const paid = Object.values(catalog.providers.rates).some((rate) => rate > 0);
  return (
    <>
      <Hint>
        {join(
          l("usage"),
          money(data.app) + " / " + money(data.appCap),
          l("workspace"),
          money(data.workspace) + " / " + money(data.workspaceCap),
        )}
      </Hint>
      {data.reserved > 0 && <Hint>{join(l("reserved"), money(data.reserved))}</Hint>}
      {budgetWarnings(data).map((key) => (
        <Hint key={key}>{l(key)}</Hint>
      ))}
      {paid && data.workspaceAlert === "disabled" ? (
        <Hint>{l("workspaceNoBudget")}</Hint>
      ) : paid && data.appAlert === "disabled" ? (
        <Hint>{l("appNoBudget")}</Hint>
      ) : null}
    </>
  );
}

export function Activity(p: AppPage) {
  const { app, c, draft } = p;
  const { appId } = app;
  const { l, time, money, word } = useLabels();
  const team = useTeam(c.orgId);
  const actor = (id: string) => team.data?.people.find((p) => p.id === id)?.name ?? id;
  const [environment, choose] = useState(""),
    [offset, page] = useState(0),
    [q, search] = useState(""),
    [active, show] = useState<Log>();
  const filter = useDeferredValue(q);
  const list = useStudioQuery<Page<Log>>(
    c,
    "jobs",
    { appId, offset, environment: environment || undefined, filter: filter || undefined, draftId: draft?.draftId },
    { poll: 9000 },
  );
  const job = useJob(c);
  const close = () => {
    show(undefined);
    job.reset();
  };
  const submit = (approve: boolean) =>
    void job.run(async () => {
      if (!active) return;
      if (active.estimate) await c.call("spend", { appId, jobId: active.jobId, approval: active.estimate, approve });
      else if (active.retry) await c.call("retry", { appId, id: active.jobId, expected: active.retry });
      close();
    });
  return (
    <Stack>
      {allowed(app, "spend") && <Budget {...p} />}
      {allowed(app, "source") && <DraftChoice p={p} view="logs" />}
      <Choice
        title={l("environment")}
        value={environment}
        items={["", "production", "draft", "source"]}
        display={(v) => (v ? word(v) : l("all"))}
        change={(v) => {
          choose(v);
          page(0);
        }}
      />
      <Field
        title={join(l("version"), l("job"))}
        limit={64}
        value={q}
        change={(v) => {
          search(v.trim());
          page(0);
        }}
      />
      {list.isError || !list.data ? (
        <State query={list} />
      ) : (
        <>
          {!list.data.items.length ? (
            <Hint>{l("empty")}</Hint>
          ) : (
            <GroupedList>
              {list.data.items.map((j) => (
                <GroupedRow
                  key={j.jobId}
                  label={join(word(j.kind), word(j.state), short(j.jobId))}
                  sub={join(time(j.updatedAt), j.code, short(j.version ?? j.revision))}
                  labelLines={3}
                  chevron
                  onPress={() => show(j)}
                />
              ))}
            </GroupedList>
          )}
          <Pages step={25} offset={offset} next={list.data.next} set={page} />
        </>
      )}
      {active && (
        <Form title={word(active.kind)} close={close}>
          <Hint>{join(word(active.state), word(active.environment), active.region, time(active.updatedAt))}</Hint>
          <Body>{join(active.jobId, actor(active.actorId))}</Body>
          <Body>{join(l("attempts"), active.attempts, active.version, active.revision, active.releaseId)}</Body>
          <Hint>{join(l("estimate"), money(active.estimatedCents), l("spent"), money(active.spentCents))}</Hint>
          {active.code && <Body>{active.code}</Body>}
          {active.output && <Body>{active.output}</Body>}
          {active.diagnostic && <Raw value={active.diagnostic} />}
          {active.approval && (
            <Button
              variant="secondary"
              label={l("versions")}
              onPress={() => {
                close();
                p.select("versions");
              }}
            />
          )}
          {active.estimate && (
            <Button variant="text" label={l("reject")} onPress={() => submit(false)} disabled={job.busy} />
          )}
          <Notice reason={job.error} />
          {(active.estimate || active.retry) && (
            <Button
              label={l(active.estimate ? "approve" : "retry")}
              variant="primary"
              disabled={job.busy}
              onPress={() => submit(true)}
            />
          )}
        </Form>
      )}
      <Browser base={p} target={p.address} label={l("logs")} />
    </Stack>
  );
}
