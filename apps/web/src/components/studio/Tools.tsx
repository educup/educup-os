import {
  allowed,
  type Client,
  type RecordApp,
  type Token,
  useJob,
  useStudioQuery,
  type Values,
} from "@agenteschat/client/lib/studio-data";
import { Button, Disclosure, useNow } from "@agenteschat/ui";
import { useState } from "react";
import { publicOrigin } from "@/lib/public-origin";
import { Receipts } from "./Confirmations";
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
  Pick,
  Raw,
  Stack,
  State,
  Status,
  useLabels,
  ValueList,
} from "./common";

type Operation = {
  id: string;
  description: string;
  approval: string;
  permission: string;
  inputSchema: Values;
  outputSchema: Values;
};
export default function Tools(props: PageProps) {
  const { app, c, select } = props;
  const { l } = useLabels();
  const operations = useStudioQuery<Operation[]>(
    c,
    "operations",
    { appId: app.appId },
    { enabled: allowed(app, "run") },
  );
  return (
    <Stack>
      <div className="wsapp-layout">
        <Stack>
          {allowed(app, "run") && (
            <Card
              title={l("operations")}
              action={
                allowed(app, "source") && (
                  <Button size="sm" variant="ghost" onClick={() => select("code", { path: manifestFile })}>
                    {manifestFile}
                  </Button>
                )
              }
            >
              <p>{l("toolsInfo")}</p>
              {operations.isError || !operations.data ? (
                <State query={operations} />
              ) : !operations.data.length ? (
                <Nothing />
              ) : (
                operations.data.map((op) => (
                  <Disclosure
                    key={op.id}
                    className="wsapp-row"
                    summary={
                      <>
                        <code>{op.id}</code> · {op.description}
                      </>
                    }
                  >
                    <Bar>
                      <Status value={op.permission} />
                      {op.approval === "required" && <Status value="required" />}
                    </Bar>
                    <Raw value={{ inputSchema: op.inputSchema, outputSchema: op.outputSchema }} />
                  </Disclosure>
                ))
              )}
            </Card>
          )}
          <ClientKeys c={c} app={app} />
        </Stack>
        <Stack>
          {allowed(app, "run") && app.releaseId && (
            <Card title={l("receipts")}>
              <Receipts app={app} c={c} />
            </Card>
          )}
          <Card title={l("clientProtocol")}>
            <p>{l("clientHint")}</p>
            {allowed(app, "run") && <Config url={publicOrigin() + "/mcp/apps/" + app.appId} label={l("business")} />}
            {allowed(app, "source") && <Config url={publicOrigin() + "/mcp/apps"} label={l("development")} />}
          </Card>
        </Stack>
      </div>
    </Stack>
  );
}
function Config({ url, label }: { url: string; label: string }) {
  const config = JSON.stringify({ mcpServers: { app: { type: "http", url } } }, null, 2);
  return (
    <div className="wsapp-row">
      <Bar>
        <strong>{label}</strong>
        <Copy text={config} />
      </Bar>
      <Raw value={config} />
    </div>
  );
}
type Issued = { id: string; token: string; resource: string; expiresAt: string };
const manifestFile = "app.yaml";
export function ClientKeys({ app, c }: { app?: RecordApp; c: Client }) {
  const { l, word, date } = useLabels();
  const now = useNow(60_000);
  const job = useJob(c);
  const query = useStudioQuery<Token[]>(c, "keys", { appId: app?.appId });
  const [issue, show] = useState(false),
    [revoke, select] = useState<Token>();
  const [result, save] = useState<Issued>();
  const dev = !app || allowed(app, "source"),
    biz = !!app && allowed(app, "run");
  const [purpose, change] = useState<"business" | "development">(biz ? "business" : "development");
  const [kind, set] = useState<"personal" | "service">("personal");
  const [name, type] = useState(""),
    [days, duration] = useState("30"),
    [scopes, assign] = useState<string[]>([]);
  const must = purpose === "business" ? "run" : "source";
  const items = (
    purpose === "business" ? ["records", "team", "decide"] : ["edit", "review", "publish", ...(!app ? ["create"] : [])]
  ).filter((right) => !app || app.rights.some((r) => r === right));
  const close = () => {
    save(undefined);
    select(undefined);
    show(false);
    job.reset();
  };
  const create = () =>
    void job.run(async () => {
      const row = await c.call<Issued>("issue-key", {
        appId: app?.appId,
        name,
        days: Number(days),
        purpose,
        kind,
        rights: [must, ...scopes],
      });
      save(row);
      type("");
      assign([]);
    });
  return (
    <Card
      title={l("keys")}
      action={
        (dev || biz) && (
          <Button variant="default" size="sm" icon="plus" onClick={() => show(true)}>
            {l("issue")}
          </Button>
        )
      }
    >
      {!query.data || query.isError ? (
        <State query={query} />
      ) : !query.data.length ? (
        <Nothing />
      ) : (
        query.data.map((t) => (
          <div className="wsapp-row" key={t.id}>
            <div className="wsapp-between">
              <strong>{t.name}</strong>
              {t.revokedAt ? (
                <Status value="revoked" />
              ) : Date.parse(t.expiresAt) <= now ? (
                <Status value="expired" />
              ) : (
                <Button variant="ghost" size="sm" onClick={() => select(t)}>
                  {l("revoke")}
                </Button>
              )}
            </div>
            <small>
              {l(t.kind === "service" ? "service" : "personalKey")} · {date(t.expiresAt)}
            </small>
            <small>{t.rights.map(word).join(" · ")}</small>
          </div>
        ))
      )}
      {revoke && (
        <Modal
          title={l("revoke")}
          small
          close={close}
          busy={job.busy}
          actions={
            <Button
              disabled={job.busy}
              onClick={() =>
                void job.run(async () => {
                  await c.call("revoke-key", { id: revoke.id });
                  close();
                })
              }
            >
              {l("revoke")}
            </Button>
          }
        >
          <strong>{revoke.name}</strong>
          <Alert value={job.error} />
        </Modal>
      )}
      {issue && (
        <Modal
          title={l("issue")}
          close={close}
          busy={job.busy}
          actions={
            !result && (
              <Button
                disabled={job.busy || !name.trim() || !(Number(days) >= 1 && Number(days) <= 90)}
                onClick={create}
              >
                {l("issue")}
              </Button>
            )
          }
        >
          {result ? (
            <>
              <p className="wsapp-warn">{l("oneTime")}</p>
              <Raw value={result.token} />
              <Copy text={result.token} />
              <ValueList
                items={[
                  ["MCP", result.resource],
                  [l("expires"), date(result.expiresAt)],
                ]}
              />
            </>
          ) : (
            <>
              <p>{l("clientHint")}</p>
              <Line label={l("keyName")} value={name} change={type} limit={96} />
              {biz && dev && (
                <Pick<"business" | "development">
                  label={l("scope")}
                  value={purpose}
                  items={["business", "development"]}
                  change={(v) => {
                    assign([]);
                    change(v);
                    set("personal");
                  }}
                />
              )}
              {app && allowed(app, "tokens") && purpose === "business" && (
                <Pick<"personal" | "service">
                  label={l("tokenKind")}
                  value={kind}
                  items={[{ label: l("personalKey"), value: "personal" }, "service"]}
                  change={set}
                />
              )}
              <Line label={l("duration")} type="number" value={days} change={duration} />
              <Status value={must} />
              <Multi items={items} selected={scopes} change={assign} />
            </>
          )}
          <Alert value={job.error} />
        </Modal>
      )}
    </Card>
  );
}
