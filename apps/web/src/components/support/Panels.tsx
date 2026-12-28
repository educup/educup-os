import { newClientId, useTeam } from "@agenteschat/client";
import type { OpenCase } from "@agenteschat/client/lib/support-desk";
import { type Decisions, useDecisions, useFrame, useSupportAnswer } from "@agenteschat/client/lib/support-panels";
import type { Placement } from "@agenteschat/client/lib/support-types";
import { Button, Disclosure } from "@agenteschat/ui";
import { lazy, Suspense, useCallback, useMemo, useState } from "react";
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
  if (placements.isError || pending.isError) return <Alert value={message(placements.error ?? pending.error)} />;
  return (
    <Stack>
      {placements.isPending ? (
        <small>{l("loading")}</small>
      ) : (
        placements.data?.map((p) => (
          <Panel item={item} key={p.id + ":" + p.revision} placement={p} decisions={decisions} />
        ))
      )}
      {!placements.isPending && !placements.data?.length && <small>{l("empty")}</small>}
      <Bar>
        <strong>{l("pending")}</strong>
        <Button variant="link" size="sm" onClick={() => void pending.refetch()}>
          {l("refresh")}
        </Button>
      </Bar>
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
    </Stack>
  );
}
function Panel({ placement: p, item, decisions }: { placement: Placement; item: OpenCase; decisions: Decisions }) {
  const { l, locale } = useLabels();
  const view = useFrame(item, p);
  const { frame } = view;
  // A native webview can expose privileged bindings. Use the same approved values and
  // explicit host actions as mobile until that webview has a separate, qualified renderer.
  const html = !inDesktopApp() && !("__TAURI_INTERNALS__" in window) ? frame?.html : undefined;
  const { busy, error, run } = useAction();
  const { resolved } = useTheme();
  const [propose, select] = useState("");
  const agent = useSupportAnswer(item);
  const initial = useMemo(
    () => frame && { input: frame.input, text: frame.result.content, data: frame.result.data },
    [frame],
  );
  const session = useMemo(() => (frame ? newClientId() : ""), [frame]);
  const { readTool } = view;
  const read = useCallback((name: string, signal: AbortSignal) => readTool(name, signal), [readTool]);
  const review = (name: string, proposal?: string) => void run(() => decisions.review(p, name, proposal));
  return (
    <div className="sd-card">
      <Bar>
        <strong>{p.name}</strong>
        <Button
          variant="link"
          size="sm"
          onClick={() => {
            view.toggle();
            agent.cancel();
            select("");
          }}
        >
          {l(view.open ? "collapse" : "open")}
        </Button>
        {view.open && (
          <Button
            variant="link"
            size="sm"
            onClick={() => {
              agent.cancel();
              select("");
              view.renew();
            }}
          >
            {l("refresh")}
          </Button>
        )}
      </Bar>
      {view.open &&
        (view.error ? (
          <p className="sd-warning">{l("failed")}</p>
        ) : frame && initial ? (
          <>
            {html && (
              <div style={{ maxHeight: p.height, overflow: "auto" }}>
                <Suspense fallback={<p>{frame.result.content}</p>}>
                  <App
                    sessionId={session}
                    title={p.name}
                    html={html}
                    display={{ theme: resolved === "dark" ? "dark" : "light", locale }}
                    read={read}
                    initial={initial}
                  />
                </Suspense>
              </div>
            )}
            {html ? (
              <Disclosure summary={l("approvedData")}>
                <p className="sd-copy">{frame.result.content}</p>
                <Values values={frame.result.data} />
              </Disclosure>
            ) : (
              <>
                <p>{l("panelFallback")}</p>
                <p className="sd-copy">{frame.result.content}</p>
                <Values values={frame.result.data} />
              </>
            )}
            {p.tools
              .filter((t) => t.mode === "review")
              .map((t) => (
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
          </>
        ) : (
          <small>{l("loading")}</small>
        ))}
      <Alert value={error} />
    </div>
  );
}
