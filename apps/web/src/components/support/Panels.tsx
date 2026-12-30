import { newClientId, useTeam } from "@agenteschat/client";
import { usePanelAdvice } from "@agenteschat/client/lib/support-assistance";
import type { OpenCase } from "@agenteschat/client/lib/support-desk";
import {
  type Decisions,
  type PanelLookups,
  panelFailure,
  refreshCaseFor,
  useDecisions,
  useFrame,
  usePanelFields,
} from "@agenteschat/client/lib/support-panels";
import { panelTitle } from "@agenteschat/client/lib/support-presentation";
import type { Frame, Placement } from "@agenteschat/client/lib/support-types";
import { Button, Disclosure } from "@agenteschat/ui";
import { lazy, Suspense, useId, useMemo } from "react";
import { LoadingLine } from "@/components/Loading";
import { inDesktopApp } from "@/lib/desktop";
import { useTheme } from "@/lib/theme";
import { Alert, Bar, Check, Line, Modal, Stack, useAction, useLabels, Values } from "./common";

const App = lazy(() => import("../SupportPanel").then((m) => ({ default: m.SupportPanel })));
type PanelProps = { item: OpenCase; refreshCase: () => Promise<boolean> };
export function Panels({ item, refreshCase }: PanelProps) {
  const { l, show } = useLabels();
  const { error, busy, run } = useAction();
  const decisions = useDecisions(item, refreshCase);
  const { current, state, placements, pending } = decisions;
  const people = useTeam(item.queue.orgId).data?.people;
  const who = (id: string) => people?.find((p) => p.id === id)?.name ?? id;
  const problem = panelFailure(placements.error ?? pending.error);
  if (placements.isPending)
    return (
      <div role="status" aria-label={l("panels")}>
        <LoadingLine width="65%" />
      </div>
    );
  const denied = pending.isError && refreshCaseFor(panelFailure(pending.error));
  if (placements.isError || denied)
    return (
      <section className="sd-block sd-panel-content">
        <strong>{l("panels")}</strong>
        <Alert value={error || l(problem)} />
        <Button size="sm" loading={busy} onClick={() => void run(() => decisions.reload(problem))}>
          {l(refreshCaseFor(problem) ? "refreshCase" : "retry")}
        </Button>
      </section>
    );
  return (
    <>
      {placements.data.map((p) => (
        <Panel item={item} key={p.id + ":" + p.revision} placement={p} decisions={decisions} />
      ))}
      {!placements.data.length && <small className="sd-block">{l("panelMissing")}</small>}
      {pending.isError && (
        <Bar>
          <small role="alert">{l("panelPendingFailed")}</small>
          <Button size="sm" variant="link" onClick={() => void pending.refetch()}>
            {l("retry")}
          </Button>
        </Bar>
      )}
      {!pending.isError && !!pending.data?.length && (
        <Bar>
          <strong>
            {l("pending")} · {pending.data.length}
          </strong>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon="refresh"
            aria-label={l("refresh") + " · " + l("pending")}
            loading={pending.isFetching}
            onClick={() => void pending.refetch()}
          />
        </Bar>
      )}
      {!pending.isError &&
        pending.data?.map((r) => (
          <Button key={r.id} disabled={busy} onClick={() => void run(() => decisions.open(r))}>
            {panelTitle(l, r.name)} · {panelTitle(l, r.label ?? show(r.tool))} · {who(r.userId)} · {show(r.state)}
          </Button>
        ))}
      {current && (
        <Modal
          title={l("reviewChanges")}
          close={decisions.pause}
          actions={
            <>
              {current.choices.map((step) => (
                <Button
                  variant={step === "cancel" ? "danger" : "primary"}
                  key={step}
                  loading={busy}
                  onClick={() => void run(() => decisions.submit(step))}
                >
                  {l(step)}
                </Button>
              ))}
            </>
          }
        >
          <strong>
            {panelTitle(l, current.name)} · {panelTitle(l, current.value.label || show(current.value.tool))}
          </strong>
          <span>
            {l("destination")} · {current.value.destination}
          </span>
          <span>
            {l("operator")} · {who(current.value.operatorId ?? item.queue.userId)}
          </span>
          {current.value.assistantId && <span>{l("aiRecommended")}</span>}
          <time>
            {l("until")} · {new Date(current.value.expiresAt).toLocaleString()}
          </time>
          <Values values={current.value.arguments} />
          <p>{l("reviewerHint")}</p>
        </Modal>
      )}
      <Alert value={error} />
      {state && <span role="status">{show(state)}</span>}
    </>
  );
}

function PanelData({ result }: { result: Frame["result"] }) {
  const { l, time } = useLabels();
  const { fields, text, update, search, empty } = usePanelFields(result, l, time);
  if (empty) return <small>{l("panelEmpty")}</small>;
  return (
    <>
      {!!result.content && <p className="sd-copy">{result.content}</p>}
      {search && <Line type="search" label={l("panelFind")} value={text} change={update} limit={140} />}
      {search && !fields.length && <small role="status">{l("panelNotFound")}</small>}
      {!!fields.length && (
        <dl className="sd-values sd-panel-data">
          {fields.map(({ key, label, value }) => (
            <div key={key}>
              <dt>{label}</dt>
              <dd className="sd-copy">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
}

function OtherData({ extra: x }: { extra: PanelLookups }) {
  const { l, show } = useLabels();
  if (!x.tools.length) return null;
  return (
    <Stack>
      <strong>{l("panelLookups")}</strong>
      <Bar>
        {x.tools.map((t) => (
          <Button
            size="sm"
            wrap
            key={t.name}
            aria-pressed={x.current === t}
            variant={x.current === t ? "primary" : "ghost"}
            onClick={() => x.lookup(x.current === t ? undefined : t.name)}
          >
            {panelTitle(l, t.label || show(t.name))}
          </Button>
        ))}
      </Bar>
      {x.current && (
        <div className="sd-card">
          <Bar>
            <strong>{panelTitle(l, x.current.label || show(x.current.name))}</strong>
            <Button
              size="sm"
              icon="close"
              variant="ghost"
              aria-label={l("panelDismiss")}
              title={l("panelDismiss")}
              iconOnly
              onClick={() => x.lookup()}
            />
          </Bar>
          {x.issue ? (
            <>
              <small role="alert">{l(x.issue)}</small>
              <Button size="sm" onClick={() => x.lookup(x.current?.name)}>
                {l("retry")}
              </Button>
            </>
          ) : x.result ? (
            <PanelData result={x.result} />
          ) : (
            <small role="status">{l("loading")}</small>
          )}
        </div>
      )}
    </Stack>
  );
}

function Panel({ placement: p, item, decisions }: { item: OpenCase; placement: Placement; decisions: Decisions }) {
  const { l, locale, show } = useLabels();
  const view = useFrame(item, p);
  const { frame } = view;
  // A native webview can expose privileged bindings. Use the same approved values and
  // explicit host actions as mobile until that webview has a separate, qualified renderer.
  const html = !inDesktopApp() && !("__TAURI_INTERNALS__" in window) ? frame?.html : undefined;
  const { busy, error, run, clear } = useAction();
  const { resolved } = useTheme();
  const advice = usePanelAdvice(item, p.id, locale);
  const initial = useMemo(
    () => frame && { input: frame.input, text: frame.result.content, data: frame.result.data },
    [frame],
  );
  const session = useMemo(() => (frame ? newClientId() : ""), [frame]);
  const contentId = useId();
  const title = panelTitle(l, p.name);
  const loading = view.open && !view.issue && !frame;
  const actions = p.tools.filter((t) => t.mode === "review");
  const review = (name: string, proposal?: string) => void run(() => decisions.review(p, name, proposal));
  const reset = () => {
    advice.reset();
    clear();
  };
  const refresh = () => {
    reset();
    view.renew();
    void decisions.pending.refetch();
  };
  const refreshTitle = l("refresh") + " · " + title;
  return (
    <section className="sd-block">
      <div className="sd-panel-header">
        <Disclosure
          className="sd-panel-heading"
          summary={<strong>{title}</strong>}
          open={view.open}
          controls={contentId}
          onOpenChange={() => {
            reset();
            view.toggle();
          }}
        />
        {view.open && !view.issue && (
          <Button
            variant="ghost"
            icon="refresh"
            iconOnly
            size="sm"
            title={refreshTitle}
            aria-label={refreshTitle}
            disabled={loading || busy}
            onClick={refresh}
          />
        )}
      </div>
      <div id={contentId} hidden={!view.open} aria-busy={loading}>
        {view.open &&
          (view.issue ? (
            <div className="sd-panel-content sd-panel-issue">
              <span role="status">{l(view.issue)}</span>
              <Bar>
                <Button
                  size="sm"
                  icon="refresh"
                  disabled={busy || item.history.isFetching}
                  loading={busy}
                  onClick={() => {
                    const issue = view.issue;
                    if (!issue || !refreshCaseFor(issue)) return refresh();
                    void run(async () => {
                      if (await decisions.reload(issue)) {
                        reset();
                        view.renew();
                      }
                    });
                  }}
                >
                  {l(refreshCaseFor(view.issue) ? "refreshCase" : "retry")}
                </Button>
              </Bar>
            </div>
          ) : frame && initial ? (
            <div className="sd-panel-content">
              {html && (
                <div style={{ maxHeight: p.height, overflow: "auto" }}>
                  <Suspense fallback={<PanelData result={frame.result} />}>
                    <App
                      sessionId={session}
                      title={title}
                      html={html}
                      display={{ theme: resolved === "dark" ? "dark" : "light", locale }}
                      read={view.readTool}
                      fallback={<PanelData result={frame.result} />}
                      initial={initial}
                    />
                  </Suspense>
                </div>
              )}
              {html ? (
                <Disclosure summary={l("approvedData")}>
                  <PanelData result={frame.result} />
                </Disclosure>
              ) : (
                <PanelData result={frame.result} />
              )}
              <OtherData extra={view.extra} />
              {!!actions.length && <small className="sd-panel-review">{l("approvalRequired")}</small>}
              {actions.map((t) => {
                const name = panelTitle(l, t.label || show(t.name));
                return (
                  <Stack key={t.name}>
                    <Bar>
                      <Button size="sm" wrap disabled={busy || advice.busy} onClick={() => review(t.name)}>
                        {name}
                      </Button>
                      {!t.appOnly && advice.enabled && advice.tool !== t.name && (
                        <Button
                          size="sm"
                          variant="ghost"
                          wrap
                          icon="sparkle"
                          aria-label={`${l("aiReviewAction")} · ${name}`}
                          disabled={busy}
                          onClick={() => advice.reset(t.name)}
                        >
                          {l("aiReviewAction")}
                        </Button>
                      )}
                    </Bar>
                    {advice.enabled && advice.tool === t.name && (
                      <div className="sd-ai-result">
                        <small>{l("aiNoAction")}</small>
                        {advice.busy ? (
                          <p role="status">{l("aiThinking")}</p>
                        ) : advice.answer && !advice.failed ? (
                          <>
                            <strong>
                              {l("aiPrivateResult")} · {advice.answer.name}
                            </strong>
                            <p className="sd-copy" dir="auto">
                              {advice.answer.text}
                            </p>
                            {advice.answer.clipped && <small>{l("clipped")}</small>}
                            {advice.answer.proposal && (
                              <Button disabled={busy} wrap onClick={() => review(t.name, advice.answer?.proposal)}>
                                {l("aiReviewRequest")} · {name}
                              </Button>
                            )}
                          </>
                        ) : (
                          <>
                            <Line
                              label={l("aiExtra")}
                              value={advice.text}
                              change={advice.write}
                              lines={2}
                              limit={1000}
                            />
                            <Check
                              title={l("aiContext")}
                              hint={l(advice.include ? "panelContext" : "panelQuestionOnly")}
                              checked={advice.include}
                              change={advice.share}
                            />
                            {advice.failed && <small role="alert">{l("aiFailed")}</small>}
                            <Button
                              variant="primary"
                              icon="sparkle"
                              disabled={busy || !advice.ready}
                              onClick={() => void advice.ask()}
                            >
                              {l(advice.failed ? "retry" : "aiAsk")}
                            </Button>
                          </>
                        )}
                        <Button size="sm" variant="ghost" onClick={() => advice.reset()}>
                          {l(advice.answer ? "dismiss" : "cancel")}
                        </Button>
                      </div>
                    )}
                  </Stack>
                );
              })}
            </div>
          ) : (
            <div role="status" className="sd-panel-content" aria-label={l("loading") + " · " + title}>
              <small>{l(view.slow ? "panelSlow" : "loading")}</small>
              <LoadingLine width="55%" />
              <LoadingLine width="90%" />
              <LoadingLine width="70%" />
            </div>
          ))}
        <Alert value={error} />
      </div>
    </section>
  );
}
