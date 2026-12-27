import { allowed, type Client, type Draft, refOf, useJob, useStudioQuery } from "@agenteschat/client/lib/studio-data";
import { type FilePage, type Matches, type Tree, useFile, writable } from "@agenteschat/client/lib/studio-source";
import { Button } from "@agenteschat/ui";
import { useBlocker } from "@tanstack/react-router";
import { lazy, useDeferredValue, useRef, useState } from "react";
import type { CodeEditorHandle } from "../code/CodeEditor";
import "../code/code.css";
import {
  Alert,
  Bar,
  Card,
  Copy,
  download,
  Line,
  Modal,
  Nothing,
  type PageProps,
  Pages,
  Pick,
  Raw,
  ShareLink,
  Stack,
  State,
  Toggle,
  useLabels,
  ValueList,
} from "./common";
import { Create } from "./Overview";

const Editor = lazy(() => import("../code/CodeEditor"));

export function DraftSelect({
  draft,
  drafts,
  select,
  panel,
}: {
  draft?: Draft;
  drafts: Draft[];
  select: PageProps["select"];
  panel: "changes" | "code" | "logs";
}) {
  const { l, word } = useLabels();
  return (
    <Pick
      label={l("draft")}
      value={draft?.draftId ?? ""}
      change={(draft) => select(panel, { draft: draft || undefined })}
      items={[
        { value: "", label: l(panel === "logs" ? "all" : "main") },
        ...drafts.map((x) => ({
          value: x.draftId,
          label: x.title + " · " + word(x.state) + " · " + x.head.slice(0, 7),
        })),
      ]}
    />
  );
}
export default function Source(props: PageProps) {
  const { app, c, draft, search, select } = props;
  const { l } = useLabels();
  const [q, searchFor] = useState(""),
    query = useDeferredValue(q.trim());
  const [full, content] = useState(false),
    [offset, set] = useState(0);
  const [modal, show] = useState<"new" | "add" | "components">();
  const revision = draft?.head ?? app.head ?? "";
  const input = { appId: app.appId, revision, query, offset };
  const byText = !!query && full;
  const tree = useStudioQuery<Tree>(c, "tree", input, { enabled: !byText });
  const found = useStudioQuery<Matches>(c, "search", input, { enabled: byText });
  const list = byText ? found : tree;
  const items = byText ? found.data?.matches : tree.data?.items;
  const path = search.path ?? items?.[0]?.path;
  const edit = writable(app, draft);
  const close = () => show(undefined);
  return (
    <Stack>
      <div className="wsapp-between">
        <DraftSelect {...props} panel="code" />
        <Bar>
          {edit ? (
            <>
              <Button size="sm" variant="default" onClick={() => show("components")}>
                {l("components")}
              </Button>
              <Button size="sm" icon="plus" onClick={() => show("add")}>
                {l("addFile")}
              </Button>
            </>
          ) : (
            allowed(app, "edit") && (
              <Button size="sm" icon="plus" onClick={() => show("new")}>
                {l("newDraft")}
              </Button>
            )
          )}
          <Button size="sm" variant="ghost" onClick={() => select("changes")}>
            {l("history")}
          </Button>
        </Bar>
      </div>
      <div className="wsapp-browser">
        <aside className="wsapp-tree">
          <Stack>
            <Line
              type="search"
              label={l("fileSearch")}
              value={q}
              limit={128}
              change={(v) => {
                searchFor(v);
                set(0);
              }}
              placeholder={l("searchHint")}
            />
            <Toggle
              label={l("searchContent")}
              value={full}
              change={(v) => {
                content(v);
                set(0);
              }}
            />
            {!items || list.isError ? (
              <State query={list} />
            ) : (
              <>
                {!items.length && <Nothing />}
                <div className="wsapp-paths">
                  {items.map((x) => (
                    <Button
                      variant="bare"
                      type="button"
                      key={x.path + ("line" in x ? ":" + x.line : "")}
                      aria-current={x.path === path ? "page" : undefined}
                      onClick={() => select("code", { path: x.path })}
                    >
                      <code>{x.path}</code>
                      {"snippet" in x ? (
                        <small>
                          {x.line} · {x.snippet}
                        </small>
                      ) : (
                        <small>{x.bytes.toLocaleString()} B</small>
                      )}
                    </Button>
                  ))}
                </div>
                <Pages offset={offset} next={list.data?.next} set={set} step={byText ? 80 : 100} />
              </>
            )}
          </Stack>
        </aside>
        {path ? <File key={path} {...props} path={path} revision={revision} /> : <Nothing title={l("file")} />}
      </div>
      {modal === "new" && <Create {...props} close={close} />}
      {modal === "add" && draft && <AddFile {...props} draft={draft} close={close} />}
      {modal === "components" && draft && <Registry c={c} draft={draft} close={close} />}
    </Stack>
  );
}
function File(props: PageProps & { path: string; revision: string }) {
  const { c, app, revision, path } = props;
  const [held, hold] = useState<string>();
  const read = useFile(c, app.appId, held ?? revision, path);
  if (!read.data || read.isError) return <State query={read} />;
  return <Content key={read.data.hash} {...props} file={read.data} hold={hold} stale={!!held && held !== revision} />;
}
function Content({
  file,
  hold,
  stale,
  c,
  app,
  draft,
  select,
  search,
}: PageProps & { file: FilePage; hold: (s: string | undefined) => void; stale: boolean }) {
  const { l } = useLabels();
  const job = useJob(c);
  const [dirty, change] = useState(false),
    [modal, show] = useState<"save" | "delete">(),
    [message, describe] = useState("");
  const editor = useRef<CodeEditorHandle | null>(null),
    leaving = useRef(false);
  const blocker = useBlocker({
    shouldBlockFn: () => dirty && !leaving.current,
    enableBeforeUnload: () => dirty && !leaving.current,
    withResolver: true,
  });
  const edit = writable(app, draft) && !file.path.toLowerCase().startsWith(".github/");
  const dirtyAt = (v: boolean) => {
    change(v);
    hold(v ? draft?.head : undefined);
  };
  const submit = () =>
    void job.run(async () => {
      if (!draft || !edit || stale || !editor.current) return;
      const remove = modal === "delete";
      const content = remove ? null : editor.current.text();
      const result = await c.call<Draft>("change", {
        ...refOf(draft),
        changes: [{ path: file.path, content, previous: file.hash }],
        message: message.trim() || l(remove ? "deleteFile" : "checkpoint"),
      });
      leaving.current = true;
      change(false);
      hold(result.head);
      show(undefined);
      if (remove) {
        await c.refresh();
        hold(undefined);
        select("code", { path: undefined });
        return;
      }
      await c.refresh();
      hold(undefined);
      leaving.current = false;
    }, false);
  return (
    <div className="wsapp-file">
      <div className="wsapp-between">
        <code>{file.path}</code>
        <Bar>
          <ShareLink orgId={c.orgId} to={{ ...search, path: file.path }} />
          <Button
            variant="ghost"
            size="sm"
            onClick={() => download(file.path.split("/").pop() ?? "source", editor.current?.text() ?? file.content)}
          >
            {l("download")}
          </Button>
          {edit && (
            <>
              <Button variant="ghost" size="sm" disabled={stale || job.busy} onClick={() => show("delete")}>
                {l("remove")}
              </Button>
              <Button size="sm" disabled={stale || !dirty || job.busy} onClick={() => show("save")}>
                {l("save")}
              </Button>
            </>
          )}
        </Bar>
      </div>
      {stale && (
        <div className="wsapp-warn">
          {l("stale")}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              editor.current?.reset(file.content);
              dirtyAt(false);
            }}
          >
            {l("refresh")}
          </Button>
        </div>
      )}
      <div className="wsapp-editor">
        <Editor
          path={file.path}
          initial={file.content}
          handle={editor}
          readOnly={!edit || job.busy || stale}
          label={file.path}
          onDirty={dirtyAt}
          onSave={() => {
            if (edit && !stale && dirty) show("save");
          }}
        />
      </div>
      {modal && (
        <Modal
          title={l(modal === "delete" ? "deleteFile" : "checkpoint")}
          close={() => show(undefined)}
          busy={job.busy}
          small
          actions={
            <Button disabled={job.busy || stale} onClick={submit}>
              {l(modal === "delete" ? "remove" : "save")}
            </Button>
          }
        >
          <code>{file.path}</code>
          <Line limit={96} label={l("checkpointMessage")} value={message} change={describe} />
          <Alert value={job.error} />
        </Modal>
      )}
      {blocker.status === "blocked" && (
        <Modal
          title={l("leaveConfirm")}
          small
          close={blocker.reset}
          actions={<Button onClick={blocker.proceed}>{l("confirm")}</Button>}
        >
          <code>{file.path}</code>
        </Modal>
      )}
    </div>
  );
}
function AddFile({ c, draft, close, select }: PageProps & { draft: Draft; close: () => void }) {
  const { l } = useLabels();
  const [path, set] = useState(""),
    [content, edit] = useState(""),
    [message, say] = useState("");
  const job = useJob(c);
  const save = () =>
    void job.run(async () => {
      await c.call("change", {
        ...refOf(draft),
        changes: [{ path, content, previous: null }],
        message: message.trim() || l("addFile"),
      });
      close();
      select("code", { path });
    });
  return (
    <Modal
      title={l("addFile")}
      close={close}
      busy={job.busy}
      actions={
        <Button onClick={save} disabled={job.busy || !path.trim()}>
          {l("save")}
        </Button>
      }
    >
      <Line label={l("filePath")} value={path} change={set} limit={256} />
      <Line label={l("code")} value={content} change={edit} limit={524288} lines={14} />
      <Line label={l("checkpointMessage")} value={message} change={say} limit={96} />
      <Alert value={job.error} />
    </Modal>
  );
}
type Block = {
  name: string;
  title: string;
  files: { path: string; content: string }[];
  meta: { license: string; version: string };
};
function Registry({ c, draft, close }: { c: Client; draft: Draft; close: () => void }) {
  const { l } = useLabels();
  const job = useJob(c);
  const [name, select] = useState("");
  const query = useStudioQuery<{ items: Block[] }>(c, "components", { appId: draft.appId });
  const item = query.data?.items.find((i) => i.name === name);
  const edit = { ...refOf(draft), items: [name] };
  const plan = useStudioQuery<{ changed: string[]; conflicts: string[] }>(
    c,
    "install",
    { ...edit, apply: false },
    { enabled: !!item },
  );
  const action = () =>
    void job.run(async () => {
      await c.call("install", { ...edit, apply: true });
      close();
    });
  return (
    <Modal
      title={l("components")}
      close={close}
      busy={job.busy}
      actions={
        <Button disabled={!plan.data?.changed.length || !!plan.data.conflicts.length || job.busy} onClick={action}>
          {l("apply")}
        </Button>
      }
    >
      {!query.data || query.isError ? (
        <State query={query} />
      ) : (
        <Pick
          label={l("component")}
          value={name}
          items={query.data.items.map((x) => ({ label: x.title, value: x.name }))}
          change={select}
        />
      )}
      {item && (
        <>
          <small>
            {item.meta.license} · {item.meta.version}
          </small>
          {item.files.map((f) => (
            <Card title={f.path} key={f.path} action={<Copy text={f.content} />}>
              <Raw value={f.content} />
            </Card>
          ))}
        </>
      )}
      {plan.data && (
        <ValueList
          items={[
            [l("changes"), plan.data.changed.join(", ") || l("none")],
            [l("conflict"), plan.data.conflicts.join(", ") || l("none")],
          ]}
        />
      )}
      <Alert value={job.error ?? plan.error} />
    </Modal>
  );
}
