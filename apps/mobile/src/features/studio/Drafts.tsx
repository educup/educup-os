import { allowed, type Draft, key, refOf, useJob } from "@agenteschat/client/lib/studio-data";
import { useState } from "react";
import { Button, GroupedList, GroupedRow } from "@/ui";
import {
  type AppPage,
  Choice,
  Field,
  Form,
  Heading,
  Hint,
  join,
  Notice,
  ShareLink,
  Stack,
  short,
  useLabels,
} from "./common";

export function DraftChoice({ p, view }: { p: AppPage; view: "code" | "changes" | "logs" }) {
  const { l, word } = useLabels();
  const items = p.drafts;
  return (
    <Choice
      title={l("draft")}
      items={["", ...items.map((v) => v.draftId)]}
      value={p.draft?.draftId ?? ""}
      change={(draft) => p.select(view, { draft: draft || undefined })}
      display={(id) => {
        const d = items.find((v) => v.draftId === id);
        return d ? join(d.title, word(d.state), short(d.head)) : l(view === "logs" ? "all" : "main");
      }}
    />
  );
}
export function DraftList(p: AppPage) {
  const { c, app, drafts, select } = p;
  const { l } = useLabels();
  const [title, name] = useState(""),
    [newId, create] = useState("");
  const job = useJob(c);
  const open = () =>
    void job.run(async () => {
      const d = await c.call<Draft>("new-draft", { appId: app.appId, draftId: newId, title, base: app.head });
      create("");
      select("preview", { draft: d.draftId });
    });
  return (
    <Stack>
      <Heading>{l("drafts")}</Heading>
      {allowed(app, "edit") && (
        <Button
          variant="secondary"
          label={l("newDraft")}
          onPress={() => {
            job.reset();
            name("");
            create(key());
          }}
        />
      )}
      {!drafts.length && <Hint>{l("newDraftHint")}</Hint>}
      {drafts.map((d) => (
        <DraftRow key={d.draftId} p={p} d={d} />
      ))}
      {newId ? (
        <Form title={l("newDraft")} close={() => create("")}>
          <Hint>{l("newDraftHint")}</Hint>
          <Field title={l("draftName")} value={title} change={name} limit={96} />
          <Notice reason={job.error} />
          <Button variant="primary" label={l("create")} disabled={job.busy || !title.trim()} onPress={open} />
        </Form>
      ) : null}
    </Stack>
  );
}
function DraftRow({ p, d }: { p: AppPage; d: Draft }) {
  const { l, time, word } = useLabels();
  const { c, select } = p;
  const job = useJob(c);
  const [confirm, show] = useState(false);
  const manage = (state: string) =>
    void job.run(async () => {
      if (state === "suspend" && d.runtime === "ready") {
        await c.call("work", { ...refOf(d), kind: "suspend", key: key() });
        select("logs", { draft: d.draftId });
        return;
      }
      await c.call("manage", { ...refOf(d), state });
      show(false);
      if (state === "submit") select("changes", { draft: d.draftId });
    });
  const ref = { draft: d.draftId };
  return (
    <Stack>
      <Heading>{d.title}</Heading>
      <Hint>{join(word(d.state), d.ownerId, time(d.updatedAt))}</Hint>
      <Hint>{join(l("base"), short(d.base), "→", short(d.head))}</Hint>
      <GroupedList>
        {d.state !== "accepted" && <GroupedRow label={l("preview")} chevron onPress={() => select("preview", ref)} />}
        <GroupedRow label={l("code")} chevron onPress={() => select("code", ref)} />
        <GroupedRow label={l("changes")} chevron onPress={() => select("changes", ref)} />
        {d.editable && (
          <>
            <GroupedRow
              label={l(d.state === "sleeping" ? "resume" : d.state === "submitted" ? "withdraw" : "suspend")}
              disabled={job.busy}
              onPress={() =>
                manage(d.state === "sleeping" ? "resume" : d.state === "submitted" ? "withdraw" : "suspend")
              }
            />
            {d.state === "active" && (
              <GroupedRow label={l("submit")} onPress={() => manage("submit")} disabled={job.busy} />
            )}
            <GroupedRow label={l("discard")} onPress={() => show(true)} disabled={job.busy} />
          </>
        )}
      </GroupedList>
      {d.state !== "accepted" && <ShareLink base={p} target={{ app: d.appId, draft: d.draftId, view: "preview" }} />}
      {confirm ? (
        <Form title={l("discard")} close={() => show(false)}>
          <Hint>{join(d.title, short(d.head))}</Hint>
          <Notice reason={job.error} />
          <Button variant="primary" label={l("discard")} disabled={job.busy} onPress={() => manage("discard")} />
        </Form>
      ) : (
        <Notice reason={job.error} />
      )}
    </Stack>
  );
}
