import { type Client, type Receipt, type RecordApp, useJob, useStudioQuery } from "@agenteschat/client/lib/studio-data";
import type { Ask } from "@agenteschat/client/lib/studio-frame";
import { useState } from "react";
import { Button, GroupedList, GroupedRow } from "@/ui";
import { Form, Heading, Hint, join, Notice, Pages, Raw, Stack, State, useLabels } from "./common";
export function Permission({ app, ask }: { app: RecordApp; ask: Ask }) {
  const { l, money } = useLabels();
  const { items, model } = ask.review;
  const [values, set] = useState<string[]>([]);
  return (
    <Form title={l(model ? "approvalTitle" : "selectShare")} close={() => ask.decide(null)}>
      <Heading>{app.name}</Heading>
      <Raw value={ask.request} />
      {model ? (
        <Hint>{join(model.model, money(model.estimate))}</Hint>
      ) : !items.length ? (
        <Hint>{l("nothing")}</Hint>
      ) : (
        <GroupedList>
          {items.map((r) => (
            <GroupedRow
              key={r.selection}
              label={r.title}
              labelLines={4}
              sub={join(r.detail, r.start, r.end)}
              toggle={values.includes(r.selection)}
              onPress={() =>
                set((v) => (v.includes(r.selection) ? v.filter((x) => x !== r.selection) : [...v, r.selection]))
              }
            />
          ))}
        </GroupedList>
      )}
      <Button
        variant="primary"
        disabled={!model && !values.length}
        label={l(model ? "approve" : "share")}
        onPress={() => ask.decide(values)}
      />
    </Form>
  );
}
export function Approve({ app, c, id, close }: { app: RecordApp; c: Client; id?: string; close?: () => void }) {
  const { l, word, time } = useLabels();
  const [offset, page] = useState(0);
  const job = useJob(c);
  const query = useStudioQuery<Receipt[]>(c, "receipts", { appId: app.appId, offset }, { poll: 15000 });
  const rows = query.data?.filter((r) => !id || r.receiptId === id);
  const action = (r: Receipt, approve: boolean) =>
    void job.run(async () => {
      await c.call("confirm", { appId: app.appId, id: r.receiptId, approval: r.approval, approve });
      close?.();
    });
  const content = (
    <Stack>
      <Hint>{l("approvalHint")}</Hint>
      {!rows || query.isError ? (
        <State query={query} />
      ) : !rows.length ? (
        <Hint>{l("empty")}</Hint>
      ) : (
        rows.map((r) => (
          <Stack key={r.receiptId}>
            <Heading>{r.operation}</Heading>
            <Hint>
              {join(word(r.status === "approval" && r.expired ? "expired" : r.status), time(r.expiresAt), r.clientId)}
            </Hint>
            <Raw value={r.args} />
            {r.status === "approval" && !r.expired && (
              <>
                <Button variant="primary" label={l("approve")} disabled={job.busy} onPress={() => action(r, true)} />
                <Button variant="secondary" label={l("reject")} disabled={job.busy} onPress={() => action(r, false)} />
              </>
            )}
          </Stack>
        ))
      )}
      {!id && <Pages offset={offset} next={rows?.length === 50 ? offset + 50 : null} set={page} />}
      <Notice reason={job.error} />
    </Stack>
  );
  return close ? (
    <Form title={join(app.name, l("approvalTitle"))} close={close}>
      {content}
    </Form>
  ) : (
    content
  );
}
