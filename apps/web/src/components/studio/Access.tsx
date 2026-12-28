import { useRoles, useTeam } from "@agenteschat/client";
import {
  type Audience,
  allowed,
  type Grant,
  projectAudiences,
  type Right,
  rights,
  useJob,
} from "@agenteschat/client/lib/studio-data";
import { Button } from "@agenteschat/ui";
import { useState } from "react";
import { Alert, Bar, Card, Line, Modal, Multi, type PageProps, Pick, Stack, Status, Toggle, useLabels } from "./common";

export default function Access(props: PageProps) {
  const { app, c, go, select } = props;
  const { l } = useLabels();
  const job = useJob(c);
  const [confirm, set] = useState(false);
  return (
    <Stack>
      {allowed(app, "access") && <Settings {...props} />}
      {app.audience === "personal" && app.ownerId === c.userId && <Transfer {...props} />}
      {allowed(app, "archive") && (
        <Card title={l("archive")}>
          <p>{l("archiveHint")}</p>
          <Bar>
            <Button variant="default" onClick={() => set(true)}>
              {l("archive")}
            </Button>
            {app.releaseId && allowed(app, "publish") && (
              <Button variant="ghost" onClick={() => select("versions")}>
                {l("unpublish")}
              </Button>
            )}
          </Bar>
          {confirm && (
            <Modal
              title={l("archive")}
              small
              close={() => set(false)}
              busy={job.busy}
              actions={
                <Button
                  disabled={job.busy}
                  onClick={() =>
                    void job.run(async () => {
                      await c.call("archive", { appId: app.appId, expected: app.revision });
                      go({}, true);
                    })
                  }
                >
                  {l("archive")}
                </Button>
              }
            >
              <strong>{app.name}</strong>
              <p>{l("archiveHint")}</p>
              <Alert value={job.error} />
            </Modal>
          )}
        </Card>
      )}
    </Stack>
  );
}
function Settings({ app, c, catalog, select }: PageProps) {
  const { l } = useLabels();
  const job = useJob(c);
  const [value, update] = useState(() => ({
    appId: app.appId,
    expected: app.revision,
    name: app.name,
    description: app.description,
    category: app.category,
    audience: app.audience,
    grants: app.grants ?? [],
    review: app.review ?? true,
    automatic: !!app.automatic,
    budgetCents: app.budgetCents ?? 0,
  }));
  const team = useTeam(c.orgId),
    roles = useRoles(c.orgId);
  const people = team.data?.people ?? [];
  const groups = roles.data?.roles.filter((r) => r.kind === "custom") ?? [];
  const [grant, set] = useState<Grant>();
  const [q, find] = useState("");
  const items = grant?.kind === "role" ? groups : people;
  const stale = value.expected !== app.revision;
  const save = () =>
    void job.run(async () => {
      await c.call("settings", value);
      select("overview", { draft: undefined });
    });
  const available = catalog.manageLinks
    ? rights
    : rights.filter(
        (r) =>
          app.rights.includes(r) &&
          !["access", "spend", "archive", "publish", "domains", "configure", "decide"].includes(r),
      );
  return (
    <Stack>
      <Card title={l("projectSetup")}>
        <div className="wsapp-columns">
          <Line label={l("name")} value={value.name} limit={96} change={(name) => update({ ...value, name })} />
          <Line
            label={l("category")}
            value={value.category}
            limit={96}
            change={(category) => update({ ...value, category })}
          />
        </div>
        <Line
          label={l("description")}
          value={value.description}
          lines={2}
          change={(description) => update({ ...value, description })}
        />
        <Pick<Audience>
          label={l("audience")}
          value={value.audience}
          items={
            app.audience === "personal"
              ? ["personal"]
              : projectAudiences(catalog.providers.internalOnly).filter((v) => v !== "personal")
          }
          disabled={app.audience === "personal" || !allowed(app, "publish")}
          change={(audience) => update({ ...value, audience })}
        />
        {["public", "hybrid"].includes(value.audience) && <p className="wsapp-warn">{l("publicHint")}</p>}
        <Toggle
          label={l("approvalRequired")}
          value={value.review}
          disabled={!allowed(app, "publish") || catalog.review}
          change={(review) => update({ ...value, review })}
        />
        <Toggle
          label={l("automatic")}
          hint={l("automaticHint")}
          value={value.automatic}
          disabled={!allowed(app, "publish") || catalog.policy?.automatic === false}
          change={(automatic) => update({ ...value, automatic })}
        />
        {allowed(app, "spend") && (
          <Line
            label={l("budget")}
            type="number"
            value={String(value.budgetCents)}
            change={(v) => update({ ...value, budgetCents: Number(v) })}
          />
        )}
      </Card>
      {value.audience !== "personal" && (
        <Card
          title={l("scope")}
          action={
            <Button
              variant="default"
              size="sm"
              icon="plus"
              onClick={() => {
                find("");
                set({ kind: "user", id: "", rights: ["run"] });
              }}
            >
              {l("grant")}
            </Button>
          }
        >
          <p>{l("grantsHint")}</p>
          {value.grants.map((g) => (
            <div key={g.kind + g.id} className="wsapp-row">
              <div className="wsapp-between">
                <Stack>
                  <strong>
                    {l(g.kind)} · {(g.kind === "role" ? groups : people).find((p) => p.id === g.id)?.name ?? g.id}
                  </strong>
                  <small>{g.rights.map((r) => l(r)).join(" · ")}</small>
                </Stack>
                <Bar>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      find("");
                      set({ ...g });
                    }}
                  >
                    {l("configure")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => update({ ...value, grants: value.grants.filter((x) => x !== g) })}
                  >
                    {l("remove")}
                  </Button>
                </Bar>
              </div>
            </div>
          ))}
          {grant && (
            <Modal
              title={l("grant")}
              close={() => set(undefined)}
              actions={
                <Button
                  disabled={!grant.id || !grant.rights.length}
                  onClick={() => {
                    update({
                      ...value,
                      grants: [...value.grants.filter((g) => g.kind !== grant.kind || g.id !== grant.id), grant],
                    });
                    set(undefined);
                  }}
                >
                  {l("apply")}
                </Button>
              }
            >
              <Pick<"role" | "user">
                label={l("select")}
                value={grant.kind}
                change={(kind) => {
                  find("");
                  set({ ...grant, kind, id: "" });
                }}
                items={["role", "user"]}
              />
              <Line type="search" label={l("filterPeople")} value={q} change={find} />
              <Pick
                label={l(grant.kind)}
                value={grant.id}
                items={items
                  .filter((x) => x.id === grant.id || x.name.toLocaleLowerCase().includes(q.trim().toLocaleLowerCase()))
                  .sort((a, b) => Number(b.id === grant.id) - Number(a.id === grant.id))
                  .slice(0, 80)
                  .map((x) => ({ value: x.id, label: x.name }))}
                change={(id) => set({ ...grant, id })}
              />
              <Multi<Right> items={available} selected={grant.rights} change={(rights) => set({ ...grant, rights })} />
              <Alert value={team.error ?? roles.error} />
            </Modal>
          )}
        </Card>
      )}
      <Alert value={stale ? l("configurationChanged") : job.error} />
      <Bar end>
        <Button disabled={job.busy || stale || !value.category.trim() || !value.name.trim()} onClick={save}>
          {l("saveSettings")}
        </Button>
      </Bar>
    </Stack>
  );
}
function Transfer({ app, c }: PageProps) {
  const { l } = useLabels();
  const job = useJob(c);
  const team = useTeam(c.orgId);
  const [id, choose] = useState(""),
    [query, find] = useState("");
  const target = typeof app.transfer?.ownerId === "string" ? app.transfer.ownerId : "";
  const send = () =>
    void job.run(() =>
      c.call("transfer", {
        appId: app.appId,
        expected: app.revision,
        action: target ? "withdraw" : "propose",
        ownerId: target || id,
      }),
    );
  return (
    <Card title={l("transfer")}>
      <p>{l("transferHint")}</p>
      {target ? (
        <Bar>
          <Status value="transferPending" />
          <code>{team.data?.people.find((x) => x.id === target)?.name ?? target}</code>
        </Bar>
      ) : (
        <>
          <small>{l("transferReady")}</small>
          <Line type="search" label={l("filterPeople")} value={query} change={find} />
          <Pick
            label={l("owner")}
            value={id}
            items={(team.data?.people ?? [])
              .filter(
                (p) =>
                  p.id !== c.userId && (p.id === id || p.name.toLocaleLowerCase().includes(query.toLocaleLowerCase())),
              )
              .slice(0, 80)
              .map((p) => ({ label: p.name, value: p.id }))}
            change={choose}
          />
        </>
      )}
      <Bar>
        <Button disabled={job.busy || (!target && (!id || !!app.releaseId))} variant="default" onClick={send}>
          {l(target ? "withdraw" : "transfer")}
        </Button>
      </Bar>
      <Alert value={job.error ?? team.error} />
    </Card>
  );
}
