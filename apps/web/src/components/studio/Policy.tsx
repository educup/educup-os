import { type RecordApp, type Policy as Rules, useJob, useStudioQuery } from "@agenteschat/client/lib/studio-data";
import { Button } from "@agenteschat/ui";
import { useState } from "react";
import { Alert, Bar, Card, type Home, Line, Modal, Pick, Toggle, useLabels } from "./common";
import { Configured } from "./NewApp";
import { ClientKeys } from "./Tools";

type Installation = { id: string; owner: string };
export default function Policy(home: Home & { close: () => void }) {
  const { c, catalog, close } = home;
  const { l, money } = useLabels();
  const [rules, set] = useState<Rules | undefined>(catalog.policy);
  const job = useJob(c);
  const sources = useStudioQuery<Installation[]>(
    c,
    "repository-options",
    {},
    { enabled: !!rules && catalog.providers.github },
  );
  const transfers = useStudioQuery<RecordApp[]>(c, "transfers");
  const [selected, select] = useState("");
  const save = () =>
    void job.run(async () => {
      if (!rules) return;
      const {
        revision,
        membersCreate,
        appLimit,
        budgetCents,
        review,
        automatic,
        installationId,
        repositoryOwner,
        region,
      } = rules;
      await c.call("policy", {
        expected: revision,
        membersCreate,
        appLimit,
        budgetCents,
        review,
        automatic,
        installationId,
        repositoryOwner,
        region,
      });
      close();
    });
  const current = [...(sources.data ?? [])];
  const sole = sources.isSuccess && current.length === 1 ? current[0] : undefined;
  const maximum = catalog.hostLimitCents;
  const over = maximum !== undefined && !!rules && rules.budgetCents > maximum;
  if (rules?.installationId && rules.repositoryOwner && !current.some((i) => i.id === rules.installationId))
    current.push({ id: rules.installationId, owner: rules.repositoryOwner });
  return (
    <Modal
      title={l("policy")}
      close={close}
      busy={job.busy}
      actions={
        rules && (
          <Button disabled={job.busy || over} onClick={save}>
            {l("save")}
          </Button>
        )
      }
    >
      <Configured catalog={catalog} />
      {catalog.providers.internalOnly && <p>{l("internalScope")}</p>}
      {!rules && <p>{l("ownerSetup")}</p>}
      {rules && (
        <>
          {maximum !== undefined && (
            <Card title={l("hostLimit")}>
              <strong>{money(maximum)}</strong>
              {sole && rules.revision === 0 && maximum > 0 && !rules.installationId && rules.budgetCents === 0 && (
                <>
                  <p>{l("setupHint")}</p>
                  <Button
                    variant="default"
                    size="sm"
                    disabled={job.busy}
                    onClick={() =>
                      set({
                        ...rules,
                        budgetCents: maximum,
                        review: true,
                        automatic: false,
                        installationId: sole.id,
                        repositoryOwner: sole.owner,
                      })
                    }
                  >
                    {l("reviewDefaults")} · {sole.owner}
                  </Button>
                </>
              )}
              {over && <Alert value={l("hostLimit") + " · " + money(maximum)} />}
            </Card>
          )}
          <Toggle
            label={l("membersCreate")}
            value={rules.membersCreate}
            change={(membersCreate) => set({ ...rules, membersCreate })}
          />
          <Toggle label={l("approvalRequired")} value={rules.review} change={(review) => set({ ...rules, review })} />
          <Toggle
            label={l("automatic")}
            hint={l("automaticHint")}
            value={rules.automatic}
            change={(automatic) => set({ ...rules, automatic })}
          />
          <div className="wsapp-columns">
            <Line
              type="number"
              label={l("appLimit")}
              value={String(rules.appLimit)}
              change={(v) => set({ ...rules, appLimit: Number(v) })}
            />
            <Line
              type="number"
              label={l("budget")}
              value={String(rules.budgetCents)}
              change={(v) => set({ ...rules, budgetCents: Number(v) })}
            />
          </div>
          {catalog.providers.regions.length ? (
            <Pick
              label={l("region")}
              items={Array.from(new Set([rules.region, ...catalog.providers.regions]))}
              value={rules.region}
              change={(region) => set({ ...rules, region })}
            />
          ) : (
            <Line label={l("region")} value={rules.region} change={(region) => set({ ...rules, region })} limit={36} />
          )}
          <Pick
            label={l("installation")}
            items={[
              { value: "", label: l("none") },
              ...current.map((i) => ({ value: i.id, label: i.owner + " · " + i.id })),
            ]}
            value={rules.installationId ?? ""}
            change={(id) =>
              set({
                ...rules,
                installationId: id || null,
                repositoryOwner: current.find((i) => i.id === id)?.owner ?? null,
              })
            }
          />
          <Alert value={sources.error} />
        </>
      )}
      {transfers.data?.map((x) => (
        <Card title={x.name} key={x.appId}>
          <p>{l("transferHint")}</p>
          <small>
            {x.ownerId} · {x.backend && l(x.backend)} · {money(x.budgetCents)}
          </small>
          <Bar>
            <Button
              variant="default"
              disabled={job.busy}
              onClick={() => {
                if (x.appId !== selected) {
                  select(x.appId);
                  return;
                }
                void job.run(() =>
                  c.call("transfer", { appId: x.appId, ownerId: c.userId, expected: x.revision, action: "accept" }),
                );
              }}
            >
              {l(x.appId === selected ? "confirm" : "transfer")}
            </Button>
          </Bar>
        </Card>
      ))}
      {catalog.manageLinks && <ClientKeys c={c} />}
      <Alert value={job.error ?? transfers.error} />
    </Modal>
  );
}
