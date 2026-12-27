import { type Client, type Receipt, type RecordApp, useJob, useStudioQuery } from "@agenteschat/client/lib/studio-data";
import type { Ask } from "@agenteschat/client/lib/studio-frame";
import { Button } from "@agenteschat/ui";
import { useState } from "react";
import { Alert, Bar, Card, Modal, Nothing, Pages, Raw, State, Status, Toggle, useLabels, ValueList } from "./common";

export function WorkspacePrompt({ app, ask }: { app: RecordApp; ask: Ask }) {
  const { l, money } = useLabels();
  const {
    review: { items, model },
    request,
    decide,
  } = ask;
  const [selection, choose] = useState<string[]>([]);
  return (
    <Modal
      title={l(model ? "approvalTitle" : "selectShare")}
      close={() => decide(null)}
      actions={
        <Button disabled={!(model || selection.length)} onClick={() => decide(selection)}>
          {l(model ? "approve" : "share")}
        </Button>
      }
    >
      <h3>{app.name}</h3>
      <Raw value={request} />
      {model ? (
        <ValueList
          items={[
            ["AI", model.model],
            [l("estimate"), money(model.estimate)],
          ]}
        />
      ) : (
        <>
          {!items.length && <Nothing />}
          {items.map((item) => (
            <Toggle
              key={item.selection}
              value={selection.includes(item.selection)}
              change={(v) => choose(v ? [...selection, item.selection] : selection.filter((i) => i !== item.selection))}
              label={item.title}
              hint={[item.detail, item.start, item.end].filter(Boolean).join(" · ")}
            />
          ))}
        </>
      )}
    </Modal>
  );
}
export function Receipts({ c, app, id, close }: { c: Client; app: RecordApp; id?: string; close?: () => void }) {
  const { appId } = app;
  const { l, date } = useLabels();
  const [offset, set] = useState(0);
  const query = useStudioQuery<Receipt[]>(c, "receipts", { appId, offset }, { poll: 15000 });
  const job = useJob(c);
  const rows = query.data?.filter((r) => !id || id === r.receiptId);
  const content =
    !rows || query.isError ? (
      <State query={query} />
    ) : (
      <>
        <p>{l("approvalHint")}</p>
        {!rows.length && <Nothing />}
        {rows.map((r) => {
          const decide = (approve: boolean) =>
            void job.run(async () => {
              await c.call("confirm", { appId, id: r.receiptId, approval: r.approval, approve });
              close?.();
            });
          return (
            <Card
              key={r.receiptId}
              title={r.operation}
              action={<Status value={r.status === "approval" && r.expired ? "expired" : r.status} />}
            >
              <Raw value={r.args} />
              <small>
                {date(r.expiresAt)} · {r.clientId ?? app.name}
              </small>
              {r.status === "approval" && !r.expired && (
                <Bar end>
                  <Button disabled={job.busy} variant="ghost" onClick={() => decide(false)}>
                    {l("reject")}
                  </Button>
                  <Button disabled={job.busy} onClick={() => decide(true)}>
                    {l("approve")}
                  </Button>
                </Bar>
              )}
            </Card>
          );
        })}
        <Alert value={job.error} />
        {!id && <Pages offset={offset} next={rows.length === 50 ? offset + 50 : null} set={set} />}
      </>
    );
  return close ? (
    <Modal title={l("approvalTitle") + " · " + app.name} close={close} busy={job.busy}>
      {content}
    </Modal>
  ) : (
    content
  );
}
