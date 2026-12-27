import {
  allowed,
  type Client,
  type Draft,
  key,
  refOf,
  useJob,
  useStudioQuery,
} from "@agenteschat/client/lib/studio-data";
import {
  type Candidate,
  type CommitHistory,
  type Comparison,
  fileChange,
  nextPanel,
  proposeRestore,
  type RestorePlan,
  restoreIsCurrent,
  writable,
} from "@agenteschat/client/lib/studio-source";
import { Button, Diff, diffLines } from "@agenteschat/ui";
import { useState } from "react";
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

export default function Changes(props: PageProps) {
  const { app, c, draft, select } = props;
  const { l, date } = useLabels();
  const [offset, page] = useState(0);
  const [pair, compare] = useState<{ before: string; after: string }>();
  const [restore, set] = useState<RestorePlan>();
  const staleRestore = !!restore && !restoreIsCurrent(restore, app, draft);
  const history = useStudioQuery<CommitHistory>(
    c,
    "history",
    { appId: app.appId, draftId: draft?.draftId, offset },
    { revision: draft?.head ?? app.head ?? undefined },
  );
  const job = useJob(c);
  const before = pair?.before ?? draft?.base ?? history.data?.items[0]?.parent;
  const after = pair?.after ?? draft?.head ?? history.data?.items[0]?.sha;
  const change = () =>
    void job.run(async () => {
      if (!restore || !draft) return;
      if (staleRestore) return;
      await c.call("restore", restore.request);
      set(undefined);
      compare(undefined);
      page(0);
    });
  return (
    <Stack>
      <div className="wsapp-between">
        <DraftSelect {...props} panel="changes" />
        <Bar>
          {pair && (
            <Button size="sm" variant="ghost" onClick={() => compare(undefined)}>
              {l("back")}
            </Button>
          )}
          <Button size="sm" variant="default" onClick={() => select("code")}>
            {l("code")}
          </Button>
        </Bar>
      </div>
      {draft && draft.state !== "accepted" && !pair && (
        <CandidateView {...props} draft={draft} key={draft.head + app.head} />
      )}
      <div className="wsapp-layout">
        <Stack>
          {before && after && before !== after ? (
            <ComparisonView c={c} appId={app.appId} before={before} after={after} key={before + after} />
          ) : (
            <Nothing title={l("noEdits")} />
          )}
        </Stack>
        <Card title={l("history")}>
          {draft && writable(app, draft) && draft.head !== draft.base && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                job.reset();
                set(proposeRestore(draft, { sha: draft.base, message: l("restoreBase") }));
              }}
            >
              {l("restoreBase")}
            </Button>
          )}
          {!history.data || history.isError ? (
            <State query={history} />
          ) : (
            <>
              {history.data.items.map((r) => (
                <div className="wsapp-row" key={r.sha}>
                  <Stack>
                    <strong>{r.message}</strong>
                    <small>
                      <Sha value={r.sha} /> · {date(r.createdAt)}
                    </small>
                    <small>{r.author}</small>
                    <Bar>
                      {r.parent && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => compare({ before: r.parent ?? "", after: r.sha })}
                        >
                          {l("compare")}
                        </Button>
                      )}
                      {draft && writable(app, draft) && draft.head !== r.sha && (
                        <Button
                          size="sm"
                          variant="default"
                          onClick={() => {
                            job.reset();
                            set(proposeRestore(draft, r));
                          }}
                        >
                          {l("restore")}
                        </Button>
                      )}
                    </Bar>
                  </Stack>
                </div>
              ))}
              {!history.data.items.length && <Nothing />}
              <Pages offset={offset} next={history.data.next} set={page} />
            </>
          )}
        </Card>
      </div>
      {restore && (
        <Modal
          title={l("restore")}
          small
          close={() => set(undefined)}
          busy={job.busy}
          actions={
            <Button disabled={job.busy || staleRestore} onClick={change}>
              {l("confirm")}
            </Button>
          }
        >
          <p>{l("restoreHint")}</p>
          <strong>{restore.message}</strong>
          <code>{restore.request.target}</code>
          <Alert value={staleRestore ? l("reviewChanged") : job.error} />
        </Modal>
      )}
    </Stack>
  );
}
export function ComparisonView({
  c,
  appId,
  before,
  after,
}: {
  c: Client;
  appId: string;
  before: string;
  after: string;
}) {
  const { l } = useLabels();
  const [offset, set] = useState(0);
  const [path, view] = useState("");
  const input = { appId, before, after, offset };
  const list = useStudioQuery<Comparison>(c, "changes", input);
  const selected = path || list.data?.items[0]?.path;
  const data = useStudioQuery<Comparison>(c, "changes", { ...input, path: selected }, { enabled: !!selected });
  return (
    <Card
      title={l("compare")}
      action={
        <Bar>
          <Sha value={before} />→<Sha value={after} />
        </Bar>
      }
    >
      {!list.data || list.isError ? (
        <State query={list} />
      ) : !list.data.total ? (
        <Nothing title={l("noEdits")} />
      ) : (
        <>
          <Pick
            label={l("files") + " · " + list.data.total}
            value={selected ?? ""}
            change={view}
            items={list.data.items.map((row) => ({
              label: row.path + " · " + l(fileChange(row.before, row.after)),
              value: row.path,
            }))}
          />
          <Pages
            offset={offset}
            next={list.data.next}
            set={(n) => {
              view("");
              set(n);
            }}
            step={100}
          />
          {!data.data || data.isError ? <State query={data} /> : <Delta result={data.data} />}
        </>
      )}
    </Card>
  );
}
function Delta({ result }: { result: Comparison }) {
  const { l } = useLabels();
  const a = result.before?.content.split("\n") ?? [],
    b = result.after?.content.split("\n") ?? [];
  return (
    <>
      {(result.before?.next || result.after?.next) && <small>{l("truncated")}</small>}
      {a.length * b.length > 500000 || a.length + b.length > 3000 ? (
        <div className="wsapp-columns">
          <Stack>
            <small>{l("before")}</small>
            <Raw value={result.before?.content ?? ""} />
          </Stack>
          <Stack>
            <small>{l("after")}</small>
            <Raw value={result.after?.content ?? ""} />
          </Stack>
        </div>
      ) : (
        <div className="wsapp-diff">
          <Diff
            aria-label={result.path ?? l("changes")}
            code
            lines={diffLines(a, b)}
            addedLabel={l("added")}
            removedLabel={l("deleted")}
          />
        </div>
      )}
    </>
  );
}
type Decision = { keep: "main" | "mine" | "manual"; content?: string };
function CandidateView({ c, app, draft: d, select, catalog }: PageProps & { draft: Draft }) {
  const { l } = useLabels();
  const job = useJob(c);
  const [checkKey, resetCheck] = useState(key);
  const [mergeKey, resetMerge] = useState(key);
  const [choices, set] = useState<Record<string, Decision>>({});
  const [open, show] = useState<{ candidate: Candidate; action: "approve" | "accept" | "integrate" }>();
  const input = refOf(d);
  const query = useStudioQuery<Candidate>(c, "review", input);
  const r = query.isError ? undefined : query.data;
  const submitted = d.state === "submitted";
  const own = !!d.editable;
  const reviewer = allowed(app, "review");
  const canDecide = reviewer && (!r?.independentReview || d.ownerId !== c.userId);
  const stale =
    !!open &&
    (!submitted ||
      r?.status !== "ready" ||
      !r?.digest ||
      open.candidate.digest !== r.digest ||
      open.candidate.currentMain !== r.currentMain ||
      open.candidate.head !== d.head ||
      open.candidate.approved !== r.approved);
  const ref = { ...input, main: r?.currentMain, digest: r?.digest };
  const queue = (kind: "checks" | "integrate") =>
    void job.run(async () => {
      await c.call("work", {
        ...(kind === "checks" ? input : ref),
        kind,
        key: kind === "checks" ? checkKey : mergeKey,
      });
      if (kind === "checks") resetCheck(key());
      else resetMerge(key());
      show(undefined);
      select("logs");
    });
  const apply = () =>
    void job.run(async () => {
      const decisions = r?.conflicts.map((path) => ({ path, ...choices[path] }));
      await c.call("resolve", { ...input, main: r?.currentMain, decisions });
    });
  const accept = () =>
    void job.run(async () => {
      const result = await c.call<{ state: string }>("accept", ref);
      show(undefined);
      select(nextPanel(result), { draft: result.state === "accepted" ? undefined : d.draftId });
    });
  return (
    <Card title={l("combined")} action={<Status value={d.state} />}>
      {!r ? (
        <State query={query} />
      ) : (
        <>
          <Bar>
            <small>{l("main")}</small>
            <Sha value={r.currentMain} />+<Sha value={r.head} />→<Sha value={r.candidate} />
            <small>
              {r.changedCount} · {l("files")}
            </small>
            {r.approved && <Status value="approved" />}
          </Bar>
          {r.migrations?.length ? <Raw value={r.migrations} /> : null}
          {r.status === "conflict" ? (
            <>
              <strong>{l("decisions")}</strong>
              {r.conflicts.map((path) => {
                const choice = choices[path];
                const update = (v: Decision) => set({ ...choices, [path]: v });
                return (
                  <div key={path} className="wsapp-row">
                    <Stack>
                      <code>{path}</code>
                      {own && (
                        <>
                          <Pick
                            label={l("select")}
                            value={choice?.keep ?? ""}
                            change={(v) => {
                              if (v === "main" || v === "mine" || v === "manual")
                                update(v === "manual" ? { keep: v, content: "" } : { keep: v });
                            }}
                            items={[
                              { label: l("chooseMain"), value: "main" },
                              { label: l("chooseMine"), value: "mine" },
                              { label: l("manual"), value: "manual" },
                            ]}
                          />
                          {choice?.keep === "manual" && (
                            <>
                              <small>{l("manualHint")}</small>
                              <Line
                                label={path}
                                lines={10}
                                limit={524288}
                                value={choice.content ?? ""}
                                change={(content) => update({ keep: "manual", content })}
                              />
                            </>
                          )}
                        </>
                      )}
                    </Stack>
                  </div>
                );
              })}
              {own && (
                <Button disabled={job.busy || r.conflicts.some((p) => !Object.hasOwn(choices, p))} onClick={apply}>
                  {l("apply")}
                </Button>
              )}
              <ComparisonView c={c} appId={app.appId} before={r.currentMain} after={r.head} />
            </>
          ) : (
            <>
              {r.independentReview && <small>{l("independent")}</small>}
              {submitted && r.status === "external" && !catalog.providers.isolatedDevelopment && (
                <Alert value={l("checks") + " · " + l("unconfigured")} />
              )}
              <Bar>
                {own && d.state === "active" && (
                  <Button
                    disabled={job.busy}
                    onClick={() => void job.run(() => c.call("manage", { ...input, state: "submit" }))}
                  >
                    {l("submit")}
                  </Button>
                )}
                {own && submitted && (
                  <Button
                    variant="ghost"
                    disabled={job.busy}
                    onClick={() => void job.run(() => c.call("manage", { ...input, state: "withdraw" }))}
                  >
                    {l("withdraw")}
                  </Button>
                )}
                {submitted && r.status === "external" && (own || reviewer) && catalog.providers.isolatedDevelopment && (
                  <Button disabled={job.busy} onClick={() => queue("checks")}>
                    {l("checks")}
                  </Button>
                )}
                {submitted && r.status === "ready" && r.digest && (
                  <>
                    {canDecide && !r.approved && (
                      <Button disabled={job.busy} onClick={() => show({ candidate: r, action: "approve" })}>
                        {l("approve")}
                      </Button>
                    )}
                    {r.approved && app.source?.repository && (own || reviewer) && (
                      <Button
                        disabled={job.busy}
                        variant="default"
                        onClick={() => show({ candidate: r, action: "integrate" })}
                      >
                        {l("mergeGit")}
                      </Button>
                    )}
                    {r.approved && (own || reviewer) && (
                      <Button disabled={job.busy} onClick={() => show({ candidate: r, action: "accept" })}>
                        {l("integrate")}
                      </Button>
                    )}
                  </>
                )}
              </Bar>
              {open && (
                <Modal
                  title={l(
                    open.action === "integrate" ? "mergeGit" : open.action === "approve" ? "approve" : "integrate",
                  )}
                  close={() => show(undefined)}
                  busy={job.busy}
                  actions={
                    <Button
                      disabled={job.busy || stale}
                      onClick={
                        open.action === "integrate"
                          ? () => queue("integrate")
                          : open.action === "accept"
                            ? accept
                            : () =>
                                void job.run(async () => {
                                  await c.call("approve", ref);
                                  show(undefined);
                                })
                      }
                    >
                      {l("confirm")}
                    </Button>
                  }
                >
                  <p>{l("reviewHint")}</p>
                  {stale && <Alert value={l("stale")} />}
                  <ValueList
                    items={[
                      [l("draft"), <code key="head">{open.candidate.head}</code>],
                      [l("main"), <code key="currentMain">{open.candidate.currentMain}</code>],
                      [l("combined"), <code key="candidate">{open.candidate.candidate}</code>],
                      [l("digest"), <code key="artifact">{open.candidate.artifact}</code>],
                    ]}
                  />
                  {app.effectiveAutomatic && <p className="wsapp-warn">{l("automatic")}</p>}
                  <Raw value={open.candidate.changed} />
                  <Alert value={job.error} />
                </Modal>
              )}
            </>
          )}
        </>
      )}
      {!open && <Alert value={job.error} />}
    </Card>
  );
}
