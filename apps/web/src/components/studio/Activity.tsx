import { useTeam } from "@agenteschat/client";
import {
  allowed,
  type Draft,
  type Job,
  key,
  type Page,
  refOf,
  useJob,
  useStudioQuery,
} from "@agenteschat/client/lib/studio-data";
import { writable } from "@agenteschat/client/lib/studio-source";
import { Button, Disclosure } from "@agenteschat/ui";
import { useDeferredValue, useState } from "react";
import {
  Alert,
  Bar,
  Card,
  Line,
  Modal,
  Nothing,
  type PageProps,
  Pages,
  Pick,
  Raw,
  Sha,
  Stack,
  State,
  Status,
  useLabels,
  ValueList,
} from "./common";
import { DraftSelect } from "./Source";

type Log = Job & { actorId: string; diagnostic?: string; region?: string; expiresAt?: string };
export default function Activity(props: PageProps) {
  const { app, c, draft, catalog, select } = props;
  const { l, word, date, money } = useLabels();
  const team = useTeam(c.orgId);
  const actor = (id: string) => team.data?.people.find((p) => p.id === id)?.name ?? id;
  const [environment, filter] = useState(""),
    [offset, page] = useState(0),
    [release, setRelease] = useState("");
  const [open, show] = useState<Log>(),
    [command, start] = useState(false);
  const appId = app.appId;
  const prefix = useDeferredValue(release);
  const query = useStudioQuery<Page<Log>>(
    c,
    "jobs",
    { appId, offset, filter: prefix || undefined, draftId: draft?.draftId, environment: environment || undefined },
    { poll: 7000 },
  );
  const job = useJob(c);
  const close = () => {
    show(undefined);
    job.reset();
  };
  const decide = (approve: boolean) =>
    void job.run(async () => {
      if (!open) return;
      if (open.estimate) await c.call("spend", { appId, jobId: open.jobId, approval: open.estimate, approve });
      else await c.call("retry", { appId, id: open.jobId, expected: open.retry });
      close();
    });
  const items = query.data?.items;
  return (
    <Stack>
      <div className="wsapp-between">
        <Bar>
          {allowed(app, "source") && <DraftSelect {...props} panel="logs" />}
          <Pick
            label={l("environment")}
            value={environment}
            items={[{ value: "", label: l("all") }, "production", "draft", "source"]}
            change={(v) => {
              page(0);
              filter(v);
            }}
          />
          <Line
            label={l("version") + " / " + l("job")}
            value={release}
            change={(v) => {
              setRelease(v.trim());
              page(0);
            }}
            type="search"
            limit={64}
          />
        </Bar>
        <Bar>
          {draft && writable(app, draft) && catalog.providers.isolatedDevelopment && (
            <Button size="sm" onClick={() => start(true)}>
              {l("runCommand")}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => void query.refetch()}>
            {l("refresh")}
          </Button>
        </Bar>
      </div>
      {!items || query.isError ? (
        <State query={query} />
      ) : (
        <>
          {!items.length && <Nothing />}
          {items.map((j) => (
            <Card key={j.jobId} title={word(j.kind)} action={<Status value={j.state} />}>
              <div className="wsapp-between">
                <Bar>
                  <Sha value={j.jobId} />
                  <small>
                    {date(j.updatedAt)} · {word(j.environment)}
                  </small>
                  {j.draftId && <Sha value={j.draftId} />}
                  {j.version && <Sha value={j.version} />}
                  {typeof j.revision === "string" && <Sha value={j.revision} />}
                  {j.estimatedCents > 0 && (
                    <small>
                      {l("estimate")} · {money(j.estimatedCents)}
                    </small>
                  )}
                  {j.spentCents != null && (
                    <small>
                      {l("credits")} · {money(j.spentCents)}
                    </small>
                  )}
                </Bar>
                <Bar>
                  {j.estimate && allowed(app, "spend") && (
                    <Button size="sm" onClick={() => show(j)}>
                      {l("spending")}
                    </Button>
                  )}
                  {j.retry && (
                    <Button size="sm" variant="default" onClick={() => show(j)}>
                      {l("retry")}
                    </Button>
                  )}
                  {j.draftId && j.state === "ready" && (
                    <Button
                      size="sm"
                      variant="default"
                      onClick={() => select(j.kind === "open" ? "preview" : "changes", { draft: j.draftId })}
                    >
                      {l(j.kind === "open" ? "preview" : "changes")}
                    </Button>
                  )}
                  {(j.kind === "publish" || j.kind === "rollback") && (
                    <Button variant="ghost" size="sm" onClick={() => select("versions", { draft: undefined })}>
                      {l("versions")}
                    </Button>
                  )}
                  {j.link?.startsWith("https://github.com/") && (
                    <a href={j.link} rel="noreferrer" target="_blank">
                      GitHub · {j.pull}
                    </a>
                  )}
                </Bar>
              </div>
              {j.code && <code>{j.code}</code>}
              {j.output && <Raw value={j.output} />}
              {j.actorId === c.userId && allowed(app, "source") && <Diagnostics {...props} id={j.jobId} />}
            </Card>
          ))}
          <Pages offset={offset} next={query.data?.next} step={25} set={page} />
        </>
      )}
      {open && (
        <Modal
          title={l(open.estimate ? "spending" : "retry")}
          close={close}
          busy={job.busy}
          actions={
            <>
              {open.estimate && (
                <Button variant="ghost" disabled={job.busy} onClick={() => decide(false)}>
                  {l("reject")}
                </Button>
              )}
              <Button disabled={job.busy} onClick={() => decide(true)}>
                {l(open.estimate ? "approve" : "retry")}
              </Button>
            </>
          }
        >
          <strong>
            {word(open.kind)} · {app.name}
          </strong>
          <ValueList
            items={[
              [l("estimate"), money(open.estimatedCents)],
              [l("job"), open.jobId],
              [l("environment"), word(open.environment)],
              [l("userAction"), actor(open.actorId)],
              [l("region"), open.region],
            ]}
          />
          {open.estimatedCents > 0 && <p>{l("externalCosts")}</p>}
          <Alert value={job.error} />
        </Modal>
      )}
      {command && draft && <Command {...props} draft={draft} close={() => start(false)} />}
    </Stack>
  );
}
function Diagnostics({ app, c, id }: PageProps & { id: string }) {
  const { l } = useLabels();
  const [enabled, expand] = useState(false);
  const query = useStudioQuery<Page<Log>>(c, "logs", { appId: app.appId, jobId: id }, { enabled });
  const log = query.data?.items[0];
  return (
    <Disclosure open={enabled} onOpenChange={expand} summary={l("diagnostics")}>
      {enabled &&
        (!query.data || query.isError ? (
          <State query={query} />
        ) : (
          <>
            <small>
              {l("attempts")} · {log?.attempts ?? 0}
            </small>
            {log?.diagnostic && <Raw value={log.diagnostic} />}
          </>
        ))}
    </Disclosure>
  );
}
function Command({ c, draft: d, close }: PageProps & { draft: Draft; close: () => void }) {
  const { l } = useLabels();
  const [program, set] = useState(""),
    [seconds, limit] = useState("30"),
    [id] = useState(key);
  const job = useJob(c);
  const send = () =>
    void job.run(async () => {
      await c.call("work", {
        kind: "command",
        key: id,
        ...refOf(d),
        argv: program.trim().split(/\r?\n/),
        seconds: Number(seconds),
      });
      close();
    });
  return (
    <Modal
      title={l("runCommand")}
      close={close}
      busy={job.busy}
      actions={
        <Button disabled={!program.trim() || job.busy} onClick={send}>
          {l("runCommand")}
        </Button>
      }
    >
      <code>
        {d.title} · {d.head}
      </code>
      <p>{l("commandHint")}</p>
      <Line label={l("command")} value={program} change={set} lines={6} limit={2048} />
      <Line label={l("timeout")} value={seconds} change={limit} type="number" />
      <Alert value={job.error} />
    </Modal>
  );
}
