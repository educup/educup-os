import { allowed, type Draft, key, refOf, useJob, useStudioQuery } from "@agenteschat/client/lib/studio-data";
import {
  type Candidate,
  type Checkpoint,
  type CommitHistory,
  type Comparison,
  fileChange,
  type Matches,
  nextPanel,
  proposeRestore,
  type RestorePlan,
  restoreIsCurrent,
  type Tree,
  useFile,
  writable,
} from "@agenteschat/client/lib/studio-source";
import { diffLines } from "@agenteschat/ui/diff";
import { useDeferredValue, useState } from "react";
import { Button, GroupedList, GroupedRow } from "@/ui";
import { DiffView } from "@/ui/DiffView";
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

export function Browse(p: AppPage) {
  const { c, app, address, draft, select } = p;
  const { l } = useLabels();
  const [q, search] = useState(""),
    [offset, page] = useState(0),
    [content, mode] = useState(false);
  const query = useDeferredValue(q.trim());
  const full = content && !!query;
  const path = address.path;
  const revision = draft?.head ?? app.head ?? "";
  const input = { appId: app.appId, revision, query, offset };
  const result = useStudioQuery<Tree>(c, "tree", input, { enabled: !path && !full });
  const found = useStudioQuery<Matches>(c, "search", input, { enabled: !path && full });
  const rows = full ? found.data?.matches : result.data?.items;
  const current = full ? found : result;
  return (
    <Stack>
      <DraftChoice p={p} view="code" />
      {path ? (
        <File key={path} p={p} path={path} revision={revision} />
      ) : (
        <>
          <Field
            title={l("fileSearch")}
            value={q}
            change={(v) => {
              page(0);
              search(v);
            }}
            limit={128}
          />
          <GroupedList>
            <GroupedRow
              label={l("searchContent")}
              toggle={content}
              onPress={() => {
                page(0);
                mode(!content);
              }}
            />
          </GroupedList>
          {current.isError || !rows ? (
            <State query={current} />
          ) : (
            <>
              {!rows.length ? (
                <Hint>{l("empty")}</Hint>
              ) : (
                <GroupedList>
                  {rows.map((x) => (
                    <GroupedRow
                      key={x.path + ("line" in x ? ":" + x.line : "")}
                      label={x.path}
                      labelLines={4}
                      sub={"line" in x ? join(x.line, x.snippet) : x.bytes + " B"}
                      chevron
                      onPress={() => select("code", { path: x.path })}
                    />
                  ))}
                </GroupedList>
              )}
              <Pages step={full ? 80 : 100} offset={offset} next={current.data?.next} set={page} />
            </>
          )}
        </>
      )}
      <Button variant="secondary" label={l("history")} onPress={() => select("changes")} />
    </Stack>
  );
}
function File({ p, path, revision }: { p: AppPage; path: string; revision: string }) {
  const { app, c, draft, select } = p;
  const { l } = useLabels();
  const [edit, change] = useState<{ text: string; hash: string; head: string }>(),
    [description, describe] = useState("");
  const [offset, page] = useState(0);
  const job = useJob(c);
  const query = useFile(c, app.appId, edit?.head ?? revision, path);
  if (!query.data || query.isError) return <State query={query} />;
  const f = query.data;
  const save = () =>
    void job.run(async () => {
      if (!edit || !draft || edit.head !== revision) return;
      await c.call("change", {
        ...refOf(draft),
        message: description.trim() || l("checkpoint"),
        changes: [{ path, content: edit.text, previous: edit.hash }],
      });
      change(undefined);
      describe("");
      page(0);
    });
  // Avoid mounting one native Text node per line or one editor holding an entire large source tree.
  const size = 12000;
  const text = Array.from(f.content);
  return (
    <Stack>
      <Button variant="text" label={l("files")} onPress={() => select("code", { path: undefined })} />
      <Heading>{f.path}</Heading>
      <Hint>{short(f.hash)}</Hint>
      {edit ? (
        <>
          <Field title={l("code")} value={edit.text} change={(v) => change({ ...edit, text: v })} multi limit={24000} />
          <Field title={l("checkpointMessage")} value={description} change={describe} limit={96} />
          {edit.head !== revision && <Hint>{l("stale")}</Hint>}
          <Button
            variant="primary"
            label={l("save")}
            disabled={job.busy || edit.head !== revision || edit.text === f.content}
            onPress={save}
          />
          <Button variant="text" label={l("cancel")} onPress={() => change(undefined)} />
          <Notice reason={job.error} />
        </>
      ) : (
        <>
          <Body>{text.slice(offset, offset + size).join("")}</Body>
          <Pages offset={offset} next={text.length > offset + size ? offset + size : null} step={size} set={page} />
          {writable(app, draft) &&
            !path.toLowerCase().startsWith(".github/") &&
            (f.size <= 24000 ? (
              <Button
                variant="secondary"
                label={l("editFile")}
                onPress={() => change({ head: revision, text: f.content, hash: f.hash })}
              />
            ) : (
              <Browser base={p} target={p.address} label={l("editFile")} />
            ))}
        </>
      )}
    </Stack>
  );
}

export function Changes(p: AppPage) {
  const { c, app, draft } = p;
  const { l, time } = useLabels();
  const [offset, page] = useState(0),
    [selected, select] = useState<Checkpoint>(),
    [restore, stage] = useState<RestorePlan>();
  const staleRestore = !!restore && !restoreIsCurrent(restore, app, draft);
  const rows = useStudioQuery<CommitHistory>(
    c,
    "history",
    { appId: app.appId, draftId: draft?.draftId, offset },
    { revision: draft?.head ?? app.head ?? undefined },
  );
  const job = useJob(c);
  const submit = () =>
    void job.run(async () => {
      if (!draft || !restore) return;
      if (staleRestore) return;
      await c.call("restore", restore.request);
      stage(undefined);
      select(undefined);
      page(0);
    });
  const before = selected?.parent ?? draft?.base;
  const after = selected?.sha ?? draft?.head;
  return (
    <Stack>
      <DraftChoice p={p} view="changes" />
      {draft && draft.state !== "accepted" && !selected && <Check p={p} d={draft} key={draft.head + app.head} />}
      {selected && <Button variant="text" label={l("back")} onPress={() => select(undefined)} />}
      {before && after && before !== after && <Differences key={before + after} p={p} before={before} after={after} />}
      <Heading>{l("history")}</Heading>
      {draft && writable(app, draft) && draft.head !== draft.base && !selected && (
        <Button
          variant="text"
          onPress={() => {
            job.reset();
            stage(proposeRestore(draft, { sha: draft.base, message: l("restoreBase") }));
          }}
          label={l("restoreBase")}
        />
      )}
      {!rows.data || rows.isError ? (
        <State query={rows} />
      ) : (
        <>
          {!rows.data.items.length ? (
            <Hint>{l("empty")}</Hint>
          ) : (
            <GroupedList>
              {rows.data.items.map((row) => (
                <GroupedRow
                  key={row.sha}
                  label={row.message}
                  sub={join(short(row.sha), time(row.createdAt), row.author)}
                  chevron
                  onPress={() => select(row)}
                />
              ))}
            </GroupedList>
          )}
          {selected && (
            <>
              <Body>{selected.sha}</Body>
              {draft && writable(app, draft) && selected.sha !== draft.head && (
                <Button
                  variant="secondary"
                  label={l("restore")}
                  onPress={() => {
                    job.reset();
                    stage(proposeRestore(draft, selected));
                  }}
                />
              )}
            </>
          )}
          <Pages offset={offset} next={rows.data.next} set={page} />
        </>
      )}
      {restore && (
        <Form title={l("restore")} close={() => stage(undefined)}>
          <Hint>{l("restoreHint")}</Hint>
          <Body>{restore.message}</Body>
          <Body>{restore.request.target}</Body>
          {staleRestore ? <Hint>{l("reviewChanged")}</Hint> : <Notice reason={job.error} />}
          <Button variant="primary" label={l("confirm")} onPress={submit} disabled={job.busy || staleRestore} />
        </Form>
      )}
    </Stack>
  );
}
export function Differences({ p, before, after }: { p: AppPage; before: string; after: string }) {
  const { l } = useLabels();
  const [offset, page] = useState(0),
    [path, select] = useState("");
  const ref = { appId: p.app.appId, before, after, offset };
  const list = useStudioQuery<Comparison>(p.c, "changes", ref);
  const chosen = path || list.data?.items[0]?.path;
  const detail = useStudioQuery<Comparison>(p.c, "changes", { ...ref, path: chosen }, { enabled: !!chosen });
  const a = detail.data?.before?.content.split("\n") ?? [],
    b = detail.data?.after?.content.split("\n") ?? [];
  const long = a.length * b.length > 130000 || a.length + b.length > 1100;
  return (
    <Stack>
      <Heading>{join(l("compare"), short(before), "→", short(after))}</Heading>
      {!list.data || list.isError ? (
        <State query={list} />
      ) : !list.data.total ? (
        <Hint>{l("noEdits")}</Hint>
      ) : (
        <>
          <Choice
            title={join(l("files"), list.data.total)}
            items={list.data.items.map((x) => x.path)}
            change={select}
            display={(v) => {
              const x = list.data?.items.find((i) => i.path === v);
              return x ? join(l(fileChange(x.before, x.after)), v) : v;
            }}
            value={chosen ?? ""}
          />
          <Pages
            next={list.data.next}
            offset={offset}
            step={100}
            set={(n) => {
              page(n);
              select("");
            }}
          />
          {!detail.data || detail.isError ? (
            <State query={detail} />
          ) : (
            <>
              {long || detail.data.before?.next || detail.data.after?.next ? <Hint>{l("truncated")}</Hint> : null}
              {long ? (
                <>
                  <Heading>{l("before")}</Heading>
                  <Body>{detail.data.before?.content.slice(0, 12000)}</Body>
                  <Heading>{l("after")}</Heading>
                  <Body>{detail.data.after?.content.slice(0, 12000)}</Body>
                </>
              ) : (
                <DiffView lines={diffLines(a, b)} />
              )}
              {chosen && (
                <Button variant="text" label={l("source")} onPress={() => p.select("code", { path: chosen })} />
              )}
            </>
          )}
        </>
      )}
    </Stack>
  );
}
function Check({ p, d }: { p: AppPage; d: Draft }) {
  const { app, c, select } = p;
  const { l } = useLabels();
  const job = useJob(c);
  const result = useStudioQuery<Candidate>(c, "review", refOf(d));
  const [open, stage] = useState<{ digest: string; main: string; action: "approve" | "accept" | "integrate" }>();
  const [checkKey, renew] = useState(key);
  const r = result.data;
  if (!r || result.isError) return <State query={result} />;
  const trigger = (action: "approve" | "accept" | "integrate") => {
    if (r.digest) stage({ action, main: r.currentMain, digest: r.digest });
  };
  const send = () =>
    void job.run(async () => {
      if (!open) return;
      const { action, ...rest } = open;
      const args = { ...refOf(d), ...rest };
      if (action === "integrate") {
        await c.call("work", { ...args, kind: "integrate", key: checkKey });
        renew(key());
        stage(undefined);
        select("logs");
        return;
      }
      const response = await c.call<{ state: string }>(action, args);
      stage(undefined);
      if (action === "accept")
        select(nextPanel(response), { draft: response.state === "accepted" ? undefined : d.draftId });
    });
  const reviewer = allowed(app, "review");
  return (
    <Stack>
      <Heading>{l("combined")}</Heading>
      <Hint>{join(short(r.currentMain), "+", short(r.head), "→", short(r.candidate))}</Hint>
      {r.status === "conflict" ? (
        <>
          <Raw value={r.conflicts} />
          <Browser base={p} target={p.address} label={l("decisions")} />
        </>
      ) : (
        <>
          {r.independentReview && <Hint>{l("independent")}</Hint>}
          {d.editable && d.state === "active" && (
            <Button
              variant="primary"
              disabled={job.busy}
              label={l("submit")}
              onPress={() => void job.run(() => c.call("manage", { ...refOf(d), state: "submit" }))}
            />
          )}
          {d.state === "submitted" && (
            <>
              {r.status === "external" &&
                (d.editable || reviewer) &&
                (p.catalog.providers.isolatedDevelopment ? (
                  <Button
                    variant="secondary"
                    label={l("checks")}
                    disabled={job.busy}
                    onPress={() =>
                      void job.run(async () => {
                        await c.call("work", { ...refOf(d), kind: "checks", key: checkKey });
                        renew(key());
                        select("logs");
                      })
                    }
                  />
                ) : (
                  <Hint>{l("unconfigured")}</Hint>
                ))}
              {r.status === "ready" &&
                (!r.approved
                  ? reviewer &&
                    (!r.independentReview || d.ownerId !== c.userId) && (
                      <Button variant="primary" label={l("approve")} onPress={() => trigger("approve")} />
                    )
                  : (reviewer || d.editable) && (
                      <>
                        {app.source?.repository && (
                          <Button variant="secondary" label={l("mergeGit")} onPress={() => trigger("integrate")} />
                        )}
                        <Button variant="primary" label={l("integrate")} onPress={() => trigger("accept")} />
                      </>
                    ))}
            </>
          )}
        </>
      )}
      {open ? (
        <Form
          title={l(open.action === "approve" ? "approve" : open.action === "accept" ? "integrate" : "mergeGit")}
          close={() => stage(undefined)}
        >
          <Hint>{l("reviewHint")}</Hint>
          <Body>{open.digest}</Body>
          <Raw value={r.changed} />
          {app.effectiveAutomatic && <Hint>{l("automatic")}</Hint>}
          <Notice reason={job.error} />
          <Button
            variant="primary"
            label={l("confirm")}
            disabled={job.busy || r.digest !== open.digest || r.currentMain !== open.main}
            onPress={send}
          />
        </Form>
      ) : (
        <Notice reason={job.error} />
      )}
    </Stack>
  );
}
