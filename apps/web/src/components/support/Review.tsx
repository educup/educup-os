import { reviewLabels } from "@agenteschat/client/lib/support-actions";
import type { Outcome, ReviewControl } from "@agenteschat/client/lib/support-desk";
import { impactView, reviewProblem } from "@agenteschat/client/lib/support-managed";
import type { FileToSend, Review } from "@agenteschat/client/lib/support-types";
import { Button } from "@agenteschat/ui";
import { useRef, useState } from "react";
import { Bar, Check, identified, Modal, Stack, useLabels, Values } from "./common";
import { Impact } from "./Managed";
import { StyledText } from "./Writing";

function Change({ entry: r }: { entry: Review }) {
  const { l, show, time } = useLabels();
  const { body, marks, draftRevision: _revision, attachments, fields, options, kind, until, ...params } = r.action;
  const { to, cc, bcc } = reviewLabels(r);
  const files = attachments as FileToSend[] | undefined;
  return (
    <div className="sd-card" data-audience={r.audience}>
      <strong>
        {r.title} · {r.externalId}
      </strong>
      <span className="sd-audience">
        {r.audience === "customer" ? l("replyInfo") : r.audience === "intercom" ? l("noteInfo") : show(kind)}
      </span>
      <dl className="sd-values">
        <div>
          <dt>{l("channel")}</dt>
          <dd>
            {r.workspace} · {r.channel === "chat" ? l("messenger") : r.channel}
          </dd>
        </div>
        <div>
          <dt>{l(r.impact && r.audience === "workflow" ? "managedIdentity" : "actualSender")}</dt>
          <dd>
            {r.sender} (ID {r.senderId}){r.shared && " · " + l("sharedSender")}
          </dd>
        </div>
      </dl>
      {r.audience === "customer" && <strong>{l("verifiedChange")}</strong>}
      {to && (
        <div>
          {l("recipients")} · {to}
        </div>
      )}
      {cc && (
        <div>
          {l("carbon")} · {cc}
        </div>
      )}
      {bcc && (
        <div>
          {l("blind")} · {bcc}
        </div>
      )}
      {r.audience === "customer" && kind === "reply" && !!r.headers?.length && (
        <small>
          {l("originalHeaders")} · {r.headers.map((h) => h.type.toUpperCase() + " " + h.email).join(", ")}
        </small>
      )}
      {r.mergeTarget && (
        <>
          <strong>{l("mergeWarning")}</strong>
          <span>
            {r.mergeTarget.title} · {r.mergeTarget.externalId} · {r.mergeTarget.channel} · {time(r.mergeTarget.updated)}
          </span>
        </>
      )}
      {r.ticketType && (
        <div>
          {r.ticketType} · {r.stateLabel?.name}
        </div>
      )}
      {!!(r.customerFields?.length || r.stateLabel?.external) && (
        <strong>
          {l("visibleToCustomer")} · {[r.stateLabel?.external, ...(r.customerFields ?? [])].filter(Boolean).join(", ")}
        </strong>
      )}
      {r.destination && (
        <div>
          {l("destination")} · {r.destination}
        </div>
      )}
      {typeof body === "string" && <StyledText text={body} marks={marks} />}
      {Array.isArray(options) && options.map((i) => <span key={i}>{i}</span>)}
      {identified(files ?? []).map(({ file: f, key }) => (
        <span key={key}>
          {f.name} · {f.type} · {Math.ceil((f.data.length * 0.75) / 1024)} KB
        </span>
      ))}
      {typeof until === "number" && (
        <span>
          {l("until")} · {time(until)}
        </span>
      )}
      {r.impact ? <Impact entry={r} /> : <Values values={params} />}
      {!!fields && <Values values={fields as Record<string, unknown>} />}
    </div>
  );
}
export function OperationReview({
  control: c,
  finished,
  allowNext = false,
}: {
  control: ReviewControl;
  allowNext?: boolean;
  finished: (results: Outcome[], reviews: Review[], advance?: boolean) => void;
}) {
  const { l, show } = useLabels();
  const [hidden, hide] = useState<Outcome[]>();
  const guard = useRef(false);
  const batch = c.batch;
  const ready = batch?.reviews ?? [];
  const quantity = ready.length > 1 || batch?.errors.length ? " · " + ready.length : "";
  const first = ready[0]?.review;
  const [option, select] = useState<{ id: string; on: boolean }>();
  const [accepted, accept] = useState<string>();
  const impact = first && impactView(first, l);
  const needsCheck = !!impact?.caution && accepted !== first?.id;
  const offer =
    allowNext && ready.length === 1 && first && (first.action.kind === "close" || first.action.kind === "snooze");
  const advance = !!(first && offer && (option?.id === first.id ? option.on : first.action.kind === "snooze"));
  const action = first?.audience === "customer" ? "sendReply" : first?.audience === "intercom" ? "sendNote" : "confirm";
  const commit = async () => {
    if (guard.current || !batch || needsCheck) return;
    guard.current = true;
    try {
      const results = await c.confirm();
      if (results)
        finished(
          results,
          ready.map((i) => i.review),
          advance,
        );
    } finally {
      guard.current = false;
    }
  };
  if (c.busy)
    return (
      <div className="sd-pending" role="status">
        <Bar>
          {l("pending")}
          {!c.writing && (
            <Button size="sm" onClick={c.cancel}>
              {l("cancel")}
            </Button>
          )}
        </Bar>
      </div>
    );
  if (batch)
    return (
      <Modal
        title={l("reviewChanges") + quantity}
        close={c.cancel}
        actions={
          first ? (
            <Button
              disabled={needsCheck}
              variant={impact?.caution ? "danger" : first.audience === "customer" || impact ? "primary" : "default"}
              onClick={() => void commit()}
            >
              {l(impact?.button ?? action) + quantity}
            </Button>
          ) : undefined
        }
      >
        {ready.map(({ review }) => (
          <Change key={review.id} entry={review} />
        ))}
        {first && impact?.caution && (
          <Check
            title={l("managedCheck")}
            checked={!needsCheck}
            change={(value) => accept(value ? first.id : undefined)}
          />
        )}
        {first && offer && (
          <Check title={l("nextAfterChange")} checked={advance} change={(on) => select({ id: first.id, on })} />
        )}
        {batch.errors.map((r) => (
          <p key={r.externalId} className="sd-warning">
            {r.externalId} · {l(reviewProblem(r.code))}
          </p>
        ))}
      </Modal>
    );
  if (c.results.length === 1 && c.results[0]?.state === "done") return null;
  if (c.results.length && c.results !== hidden)
    return (
      <Modal title={l("history")} small close={() => hide(c.results)}>
        <Stack>
          {c.results.map((r) => (
            <div key={r.externalId} className={r.state === "done" ? "sd-ok" : "sd-warning"}>
              {r.externalId} · {show(r.state)}
            </div>
          ))}
        </Stack>
      </Modal>
    );
  return null;
}
