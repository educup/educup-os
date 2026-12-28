import { allowed, key, type Page, useJob, useStudioQuery, type Values } from "@agenteschat/client/lib/studio-data";
import { Button, Disclosure } from "@agenteschat/ui";
import { useState } from "react";
import {
  Alert,
  Bar,
  Card,
  Copy,
  Line,
  Modal,
  Multi,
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

type Services = {
  releaseId: string | null;
  backend: string;
  revision?: string;
  permissions?: string[];
  migrations?: string[];
  functions?: Values[];
  schedules?: Values[];
  environment?: string[];
  schema?: string;
};
type Variable = { environment: "production" | "draft"; name: string; version: number; updatedAt: string };
type Domain = {
  hostname: string;
  status: string;
  checked: string | null;
  records: { type: string; name: string; value: string }[];
};
type Settings = { revision: number; releaseId: string | null; allowed: string[]; declared: string[] };
type Hook = { id: string; events: string[]; origin: string; changedAt: string; nextTick: string | null };
type Attempt = {
  id: string;
  releaseId: string;
  event: string;
  state: string;
  attempts: number;
  createdAt: string;
  status?: number;
  retryAt: string | null;
};
type Deliveries = Page<Attempt> & { hook: Hook | null };

export default function Infrastructure(p: PageProps) {
  const { app, catalog, select } = p;
  const { l } = useLabels();
  return (
    <div className="wsapp-layout">
      <Stack>
        {allowed(app, "configure", "source") && <Resources {...p} />}
        {allowed(app, "configure") && <Bindings {...p} />}
        {!catalog.providers.internalOnly && allowed(app, "domains") && <Domains {...p} />}
        {allowed(app, "spend") && (
          <Card title={l("spend")}>
            <Bar>
              <Button variant="default" onClick={() => select("logs", { draft: undefined })}>
                {l("requests")}
              </Button>
              <Button variant="ghost" onClick={() => select("overview")}>
                {l("usage")}
              </Button>
            </Bar>
          </Card>
        )}
      </Stack>
      <Stack>
        {allowed(app, "configure") && catalog.manageLinks && (
          <>
            {allowed(app, "run") && app.releaseId && <Connections {...p} key={app.releaseId} />}
            <Hooks {...p} />
          </>
        )}
        <Card title={l("estimate")}>
          <Costs {...p} />
          <small>{l("externalCosts")}</small>
        </Card>
      </Stack>
    </div>
  );
}
function Costs({ catalog: { providers: p } }: PageProps) {
  const { l, money } = useLabels();
  return (
    <ValueList
      items={[
        [l("livePreview"), p.isolatedDevelopment ? money(p.rates.sandbox) : l("unconfigured")],
        [l("build"), p.isolatedDevelopment ? money(p.rates.build) : l("unconfigured")],
        !p.internalOnly && [l("managed"), p.managedData ? money(p.rates.backend) : l("unconfigured")],
        !p.internalOnly && [l("domain"), p.deployments ? money(p.rates.domain) : l("unconfigured")],
        [
          l("publish"),
          p.internalOnly
            ? l("internalScope") + " · " + money(0)
            : p.deployments
              ? money(p.rates.deploy)
              : l("staticPreview"),
        ],
      ]}
    />
  );
}
function Resources({ app, c, catalog, select }: PageProps) {
  const { l, money, word } = useLabels();
  const query = useStudioQuery<Services>(c, "services", { appId: app.appId });
  const [confirm, set] = useState(false);
  const [nonce, renew] = useState(key);
  const p = catalog.providers;
  const regions = catalog.region === "auto" && p.regions.length ? p.regions : [catalog.region];
  const [region, locate] = useState(regions[0] ?? "auto");
  const job = useJob(c);
  const send = () =>
    void job.run(async () => {
      await c.call("work", { appId: app.appId, expected: app.revision, key: nonce, kind: "provision_backend", region });
      renew(key());
      set(false);
      select("logs", { draft: undefined });
    });
  const data = query.data;
  return (
    <Card title={l("backendInfo")}>
      {query.isError || !data ? (
        <State query={query} />
      ) : (
        <>
          <Bar>
            <Status value={data.backend} />
            {data.releaseId ? <Sha value={data.revision} /> : <Status value="notPublished" />}
          </Bar>
          {data.backend === "managed" &&
            (p.managedData && allowed(app, "configure", "edit") ? (
              <Bar>
                <Button variant="default" onClick={() => set(true)}>
                  {l("provision_backend")}
                </Button>
              </Bar>
            ) : (
              <small>{l("unconfigured")}</small>
            ))}
          {data.releaseId && (
            <>
              <ValueList
                items={[
                  [l("scope"), data.permissions?.map(word).join(", ") || l("none")],
                  [l("migrations"), data.migrations?.join(", ") || l("none")],
                  [l("revision"), data.schema],
                  [l("variables"), data.environment?.join(", ") || l("none")],
                ]}
              />
              {!!data.functions?.length && (
                <Disclosure summary={l("functions")}>
                  <Raw value={data.functions} />
                </Disclosure>
              )}
              {!!data.schedules?.length && (
                <Disclosure summary={l("schedule")}>
                  <Raw value={data.schedules} />
                </Disclosure>
              )}
            </>
          )}
        </>
      )}
      {confirm && (
        <Modal
          title={l("provision_backend")}
          close={() => set(false)}
          busy={job.busy}
          actions={
            <Button disabled={job.busy} onClick={send}>
              {l("request")}
            </Button>
          }
        >
          <p>{l("backendApproval")}</p>
          <Pick
            label={l("region")}
            items={regions}
            value={region}
            change={(v) => {
              renew(key());
              locate(v);
            }}
          />
          <ValueList
            items={[
              [l("estimate"), money(p.rates.backend)],
              [l("name"), app.name],
            ]}
          />
          <small>{l("externalCosts")}</small>
          <Alert value={job.error} />
        </Modal>
      )}
    </Card>
  );
}
function Bindings({ app, c }: PageProps) {
  const { l, date } = useLabels();
  const job = useJob(c);
  const list = useStudioQuery<Variable[]>(c, "bindings", { appId: app.appId });
  const [edit, set] = useState<Variable>(),
    [value, write] = useState(""),
    [deleting, remove] = useState(false);
  const change = (v: Variable, del = false) => {
    write("");
    job.reset();
    set(v);
    remove(del);
  };
  const close = () => {
    write("");
    set(undefined);
  };
  const save = () =>
    void job.run(async () => {
      if (!edit) return;
      await c.call("binding", {
        appId: app.appId,
        environment: edit.environment,
        name: edit.name,
        expected: edit.version,
        value: deleting ? null : value,
      });
      close();
    });
  return (
    <Card
      title={l("variables")}
      action={
        <Button
          size="sm"
          variant="default"
          icon="plus"
          onClick={() => change({ name: "", version: 0, updatedAt: "", environment: "draft" })}
        >
          {l("add")}
        </Button>
      }
    >
      <small>{l("secretHint")}</small>
      {!list.data || list.isError ? (
        <State query={list} />
      ) : !list.data.length ? (
        <Nothing />
      ) : (
        list.data.map((v) => (
          <div className="wsapp-row" key={v.environment + v.name}>
            <Bar>
              <code>{v.name}</code>
              <Status value={v.environment} />
              <small>{date(v.updatedAt)}</small>
            </Bar>
            {(v.environment === "draft" || allowed(app, "publish")) && (
              <Bar>
                <Button size="sm" variant="ghost" onClick={() => change(v)}>
                  {l("replace")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => change(v, true)}>
                  {l("remove")}
                </Button>
              </Bar>
            )}
          </div>
        ))
      )}
      {edit && (
        <Modal
          title={l(deleting ? "remove" : "secret")}
          small
          close={close}
          busy={job.busy}
          actions={
            <Button disabled={job.busy || !edit.name || (!deleting && !value)} onClick={save}>
              {l(deleting ? "remove" : "save")}
            </Button>
          }
        >
          <Pick<Variable["environment"]>
            label={l("environment")}
            value={edit.environment}
            disabled={!!edit.version}
            items={allowed(app, "publish") ? ["draft", "production"] : ["draft"]}
            change={(environment) => set({ ...edit, environment })}
          />
          <Line
            label={l("name")}
            disabled={!!edit.version}
            value={edit.name}
            limit={64}
            change={(v) => set({ ...edit, name: v.toUpperCase() })}
          />
          {!deleting && <Line label={l("secret")} type="password" value={value} change={write} limit={8192} />}
          <Alert value={job.error} />
        </Modal>
      )}
    </Card>
  );
}
function Domains({ app, c, catalog }: PageProps) {
  const { l, date, money } = useLabels();
  const job = useJob(c);
  const query = useStudioQuery<{ automatic: string | null; custom: Domain[] }>(c, "domains", { appId: app.appId });
  const [host, set] = useState("");
  const [action, show] = useState<{ hostname: string; action: "add" | "verify" | "detach"; key: string }>();
  const save = () =>
    void job.run(async () => {
      await c.call("domain", { appId: app.appId, ...action });
      show(undefined);
      set("");
    });
  const p = catalog.providers;
  return (
    <Card title={l("domains")}>
      {!query.data || query.isError ? (
        <State query={query} />
      ) : (
        <>
          {query.data.automatic ? (
            <Bar>
              <code>{query.data.automatic}</code>
              <Copy text={"https://" + query.data.automatic} />
            </Bar>
          ) : (
            <small>{l("unconfigured")}</small>
          )}
          {query.data.custom.map((item) => (
            <div key={item.hostname} className="wsapp-row">
              <Stack>
                <Bar>
                  <strong>{item.hostname}</strong>
                  <Status value={item.status} />
                  <small>{date(item.checked)}</small>
                </Bar>
                <p>{l("domainHint")}</p>
                {item.records.map((r) => (
                  <Bar key={r.type}>
                    <strong>{r.type}</strong>
                    <code>{r.name}</code>
                    <code>{r.value}</code>
                    <Copy text={r.value} />
                  </Bar>
                ))}
                <Bar>
                  <Button
                    size="sm"
                    variant="default"
                    onClick={() => show({ action: "verify", hostname: item.hostname, key: key() })}
                  >
                    {l("verify")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => show({ action: "detach", hostname: item.hostname, key: key() })}
                  >
                    {l("detach")}
                  </Button>
                </Bar>
              </Stack>
            </div>
          ))}
          {p.deployments && query.data.automatic && (
            <>
              <Line label={l("domain")} value={host} change={set} limit={253} placeholder={l("domainExample")} />
              <Bar end>
                <Button
                  size="sm"
                  variant="default"
                  disabled={!host.trim()}
                  onClick={() => show({ action: "add", hostname: host.trim().toLowerCase(), key: key() })}
                >
                  {l("add")}
                </Button>
              </Bar>
            </>
          )}
        </>
      )}
      {action && (
        <Modal
          title={l(action.action)}
          close={() => show(undefined)}
          busy={job.busy}
          small
          actions={
            <Button disabled={job.busy} onClick={save}>
              {l("confirm")}
            </Button>
          }
        >
          <code>{action.hostname}</code>
          {action.action === "verify" && (
            <small>
              {l("estimate")} · {money(p.rates.domain)}
            </small>
          )}
          <Alert value={job.error} />
        </Modal>
      )}
    </Card>
  );
}
function Connections({ app, c }: PageProps) {
  const { l } = useLabels();
  const query = useStudioQuery<Settings>(c, "connections", { appId: app.appId });
  const [selection, set] = useState<Settings>();
  const job = useJob(c);
  const v = selection ?? query.data;
  const save = () =>
    void job.run(async () => {
      if (!v) return;
      await c.call("grant-connections", {
        appId: app.appId,
        releaseId: v.releaseId,
        expected: v.revision,
        allowed: v.allowed,
      });
      set(undefined);
    });
  return (
    <Card title={l("connections")}>
      <small>{l("connectionHint")}</small>
      {!v || query.isError ? (
        <State query={query} />
      ) : !v.declared.length ? (
        <Nothing />
      ) : (
        <>
          <Multi selected={v.allowed} items={v.declared} change={(allowed) => set({ ...v, allowed })} />
          <Bar end>
            <Button variant="default" size="sm" disabled={!selection || job.busy} onClick={save}>
              {l("save")}
            </Button>
          </Bar>
        </>
      )}
      <Alert value={job.error} />
    </Card>
  );
}
function Hooks({ app, c }: PageProps) {
  const { l, word, date } = useLabels();
  const [offset, page] = useState(0);
  const [editing, show] = useState<"configure" | "disable">();
  const [url, set] = useState(""),
    [events, choose] = useState<string[]>([]),
    [secret, save] = useState(""),
    [expected, bind] = useState<string | null>(null);
  const job = useJob(c);
  const query = useStudioQuery<Deliveries>(c, "deliveries", { appId: app.appId, offset });
  const data = query.data;
  const start = (mode: "configure" | "disable") => {
    job.reset();
    bind(data?.hook?.id ?? null);
    choose(data?.hook?.events ?? []);
    set("");
    save("");
    show(mode);
  };
  const close = () => {
    set("");
    save("");
    show(undefined);
  };
  const change = () =>
    void job.run(async () => {
      const answer = await c.call<{ secret?: string }>("webhook", {
        appId: app.appId,
        expected,
        target: editing === "configure" ? { url, events } : null,
      });
      if (answer.secret) {
        save(answer.secret);
        set("");
      } else close();
    });
  return (
    <Card
      title={l("webhook")}
      action={
        <Button variant="default" size="sm" onClick={() => start("configure")} disabled={!data || query.isError}>
          {l(data?.hook ? "rotate" : "configure")}
        </Button>
      }
    >
      {!data || query.isError ? (
        <State query={query} />
      ) : (
        <>
          {data.hook ? (
            <>
              <code>{data.hook.origin}</code>
              <small>{data.hook.events.map(word).join(" · ")}</small>
              <Bar>
                <small>
                  {l("schedule")} · {date(data.hook.nextTick)}
                </small>
                <Button size="sm" variant="ghost" onClick={() => start("disable")}>
                  {l("disable")}
                </Button>
              </Bar>
            </>
          ) : (
            <small>{l("none")}</small>
          )}
          {!!data.items.length && <strong>{l("deliveries")}</strong>}
          {data.items.map((x) => (
            <div key={x.id} className="wsapp-row">
              <Bar>
                <strong>{word(x.event)}</strong>
                <Status value={x.state} />
                <Sha value={x.releaseId} />
              </Bar>
              <small>
                {date(x.createdAt)} · {l("attempts")} · {x.attempts} · HTTP {x.status ?? "—"}
              </small>
            </div>
          ))}
          <Pages offset={offset} next={data.next} set={page} step={25} />
        </>
      )}
      {editing && (
        <Modal
          title={l("webhook")}
          close={close}
          busy={job.busy}
          actions={
            !secret && (
              <Button
                disabled={job.busy || (editing === "configure" && (!url.trim() || !events.length))}
                onClick={change}
              >
                {l(editing === "disable" ? "disable" : "save")}
              </Button>
            )
          }
        >
          {secret ? (
            <>
              <p className="wsapp-warn">{l("oneTime")}</p>
              <Raw value={secret} />
              <Copy text={secret} />
            </>
          ) : (
            <>
              <p>{l("hookHint")}</p>
              {editing === "configure" ? (
                <>
                  <Line type="url" label={l("callback")} value={url} limit={1024} change={set} />
                  <Multi
                    items={["release.activated", "operation.committed", "schedule.elapsed"]}
                    selected={events}
                    change={choose}
                  />
                </>
              ) : (
                <code>{data?.hook?.origin}</code>
              )}
            </>
          )}
          <Alert value={job.error} />
        </Modal>
      )}
    </Card>
  );
}
