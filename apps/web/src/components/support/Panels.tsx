import { newClientId, useTeam } from "@agenteschat/client";
import type { OpenCase } from "@agenteschat/client/lib/support-desk";
import { type Decisions, useDecisions, useFrame, useSupportAnswer } from "@agenteschat/client/lib/support-panels";
import { panelFields } from "@agenteschat/client/lib/support-presentation";
import type { Frame, Placement } from "@agenteschat/client/lib/support-types";
import { Button, Disclosure } from "@agenteschat/ui";
import { lazy, Suspense, useId, useMemo, useState } from "react";
import { LoadingLine } from "@/components/Loading";
import { inDesktopApp } from "@/lib/desktop";
import { useTheme } from "@/lib/theme";
import { Alert, Bar, Modal, Stack, useAction, useLabels, Values } from "./common";

const App = lazy(() => import("../SupportPanel").then((m) => ({ default: m.SupportPanel })));
export function Panels({ item }: { item: OpenCase }) {
  const { l, message, show } = useLabels();
  const { error, busy, run } = useAction();
  const decisions = useDecisions(item);
  const { current, state, placements, pending } = decisions;
  const people = useTeam(item.queue.orgId).data?.people;
  const who = (id: string) => people?.find((p) => p.id === id)?.name ?? id;
  const refresh = () => void Promise.all([placements.refetch(), pending.refetch()]);
  if (placements.isPending)
    return (
      <div role="status" aria-label={l("panels")}>
        <LoadingLine width="65%" />
      </div>
    );
  if (placements.isError || pending.isError)
    return (
      <Stack>
        <Alert value={message(placements.error ?? pending.error)} />
        <Button size="sm" onClick={refresh}>
          {l("retry")}
        </Button>
      </Stack>
    );
  return (
    <>
      {placements.data.map((p) => (
        <Panel item={item} key={p.id + ":" + p.revision} placement={p} decisions={decisions} />
      ))}
      {!!pending.data?.length && (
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
      {pending.data?.map((r) => (
        <Button key={r.id} disabled={busy} onClick={() => void run(() => decisions.open(r))}>
          {r.name} · {r.label ?? r.tool} · {who(r.userId)} · {show(r.state)}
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
            {current.name} · {current.value.label && <> {current.value.label} · </>}
            {current.value.tool}
          </strong>
          <span>
            {l("destination")} · {current.value.destination}
          </span>
          <span>
            {l("operator")} · {who(current.value.operatorId ?? item.queue.userId)}
          </span>
          {current.value.assistantId && (
            <span>
              {l("assistant")} · {current.value.assistantId}
            </span>
          )}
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
  const fields = useMemo(() => panelFields(result.data, l, time), [result.data, l, time]);
  if (!result.content && !fields.length) return <small>{l("panelEmpty")}</small>;
  return (
    <>
      {!!result.content && <p className="sd-copy">{result.content}</p>}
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

function Panel({ placement: p, item, decisions }: { placement: Placement; item: OpenCase; decisions: Decisions }) {
  const { l, locale } = useLabels();
  const view = useFrame(item, p);
  const { frame } = view;
  // A native webview can expose privileged bindings. Use the same approved values and
  // explicit host actions as mobile until that webview has a separate, qualified renderer.
  const html = !inDesktopApp() && !("__TAURI_INTERNALS__" in window) ? frame?.html : undefined;
  const { busy, error, run, clear } = useAction();
  const { resolved } = useTheme();
  const [propose, select] = useState("");
  const agent = useSupportAnswer(item);
  const initial = useMemo(
    () => frame && { input: frame.input, text: frame.result.content, data: frame.result.data },
    [frame],
  );
  const session = useMemo(() => (frame ? newClientId() : ""), [frame]);
  const contentId = useId();
  const loading = view.open && !view.unlinked && !view.error && !frame;
  const actions = p.tools.filter((t) => t.mode === "review");
  const review = (name: string, proposal?: string) => void run(() => decisions.review(p, name, proposal));
  const reset = () => {
    agent.cancel();
    select("");
    clear();
  };
  const refresh = () => {
    reset();
    view.renew();
    void decisions.pending.refetch();
  };
  const refreshTitle = l("refresh") + " · " + p.name;
  return (
    <section className="sd-block">
      <div className="sd-panel-header">
        <Disclosure
          className="sd-panel-heading"
          summary={<strong>{p.name}</strong>}
          open={view.open}
          controls={contentId}
          onOpenChange={() => {
            reset();
            view.toggle();
          }}
        />
        {view.open && !view.unlinked && (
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
          (view.unlinked ? (
            <small>{l("panelContact")}</small>
          ) : view.error ? (
            <Bar>
              <span role="alert" className="sd-warning">
                {l("panelLoadFailed")}
              </span>
              <Button variant="link" onClick={refresh}>
                {l("retry")}
              </Button>
            </Bar>
          ) : frame && initial ? (
            <div className="sd-panel-content">
              {html && (
                <div style={{ maxHeight: p.height, overflow: "auto" }}>
                  <Suspense fallback={<PanelData result={frame.result} />}>
                    <App
                      sessionId={session}
                      title={p.name}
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
              {!!actions.length && <small className="sd-panel-review">{l("approvalRequired")}</small>}
              {actions.map((t) => (
                <Bar key={t.name}>
                  <Button size="sm" disabled={busy} onClick={() => review(t.name)}>
                    {t.label ?? l("review") + " · " + t.name}
                  </Button>
                  {!t.appOnly &&
                    item.queue.account.assistant &&
                    item.queue.account.policy?.grants.includes("assist") && (
                      <Button
                        variant="link"
                        size="sm"
                        disabled={busy}
                        onClick={() => {
                          select(t.name);
                          void run(() =>
                            agent.ask({
                              task: "suggest",
                              text: "",
                              language: locale,
                              shareContext: true,
                              panel: { id: p.id, tool: t.name },
                            }),
                          );
                        }}
                      >
                        {l("assistant")} · {l("suggest")}
                      </Button>
                    )}
                </Bar>
              ))}
              {agent.busy && <Button onClick={agent.cancel}>{l("cancel")}</Button>}
              {agent.answer && (
                <Stack>
                  <small>
                    {agent.answer.name} · {l("chatInfo")}
                  </small>
                  <p className="sd-copy">{agent.answer.text}</p>
                  {agent.answer.proposal && (
                    <Button disabled={busy} onClick={() => review(propose, agent.answer?.proposal)}>
                      {l("review")} · {propose}
                    </Button>
                  )}
                </Stack>
              )}
            </div>
          ) : (
            <div role="status" className="sd-panel-content" aria-label={l("loading") + " · " + p.name}>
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
