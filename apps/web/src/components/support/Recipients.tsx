import {
  type ActionForm,
  type FormChange,
  personName,
  recipientChoices,
} from "@agenteschat/client/lib/support-actions";
import {
  type Queue,
  type ReviewControl,
  useComparedHistory,
  useNewMessage,
  usePeople,
} from "@agenteschat/client/lib/support-desk";
import type { Target } from "@agenteschat/client/lib/support-types";
import { useWriting } from "@agenteschat/client/lib/support-writing";
import { Button, Field, Textarea } from "@agenteschat/ui";
import { hasRight } from "@agenteschat/ui/support-access";
import { useEffect, useRef } from "react";
import { Alert, Bar, Choice, Line, Modal, More, useAction, useLabels } from "./common";
import { FormatToggle, Formatting } from "./Writing";

export function PersonPicker({
  people,
  select,
  exclude = [],
}: {
  people: ReturnType<typeof usePeople>;
  select: (v: (typeof people.items)[number]) => void;
  exclude?: string[];
}) {
  const { l, message } = useLabels();
  const results = people.items.filter((v) => !exclude.includes(v.id));
  return (
    <>
      <Line type="search" label={l("findContact")} limit={180} value={people.text} change={people.set} />
      {people.error ? (
        <Alert value={message(people.error)} />
      ) : people.pending ? (
        <small>{l("loading")}</small>
      ) : people.text.trim().length >= 2 && !results.length ? (
        <small>{l("noPerson")}</small>
      ) : null}
      {results.map((v) => (
        <Button key={v.id} variant="ghost" onClick={() => select(v)}>
          {personName(v)}
        </Button>
      ))}
    </>
  );
}
export function AddressEditor({
  queue,
  a,
  change,
  emailOnly,
}: {
  queue: Queue;
  a: ActionForm;
  change: FormChange;
  emailOnly?: boolean;
}) {
  const { l, message } = useLabels();
  const copies = a.channel === "email" && hasRight(queue.account.policy, "copies");
  const people = usePeople(queue, copies);
  const options = recipientChoices(a, people.items);
  const email = hasRight(queue.account.policy, "startEmail") && (queue.account.dataFields?.includes("email") ?? true);
  return (
    <>
      {!emailOnly && (
        <Choice
          label={l("channel")}
          value={a.channel}
          change={(channel) => change({ channel, cc: [], bcc: [] })}
          items={[{ value: "in_app", label: "Messenger" }, ...(email ? [{ value: "email", label: l("email") }] : [])]}
        />
      )}
      {copies && (
        <>
          {(["cc", "bcc"] as const).map((mode) => (
            <Bar key={mode}>
              <strong>{l(mode === "cc" ? "carbon" : "blind")}</strong>
              {a[mode].map((v) => (
                <Button
                  size="sm"
                  key={v.id}
                  title={l("remove")}
                  onClick={() => change({ [mode]: a[mode].filter((x) => v.id !== x.id) })}
                >
                  {personName(v)} ×
                </Button>
              ))}
            </Bar>
          ))}
          <Line label={l("copies")} type="search" value={people.text} change={people.set} limit={180} />
          {people.error ? (
            <Alert value={message(people.error)} />
          ) : people.pending ? (
            <small>{l("loading")}</small>
          ) : people.text.trim().length >= 2 && !options.length ? (
            <small>{l("noPerson")}</small>
          ) : null}
          {options.map((p) => (
            <Bar key={p.id}>
              <span>{personName(p)}</span>
              {(["cc", "bcc"] as const).map((mode) => (
                <Button
                  key={mode}
                  size="sm"
                  disabled={a[mode].length >= 5}
                  onClick={() => {
                    change({ [mode]: [...a[mode], p] });
                    people.set("");
                  }}
                >
                  {l(mode === "cc" ? "carbon" : "blind")}
                </Button>
              ))}
            </Bar>
          ))}
        </>
      )}
    </>
  );
}
export function NewConversation({
  queue,
  review,
  close,
  copiedText,
}: {
  queue: Queue;
  review: ReviewControl;
  close: () => void;
  copiedText?: string;
}) {
  const { l } = useLabels();
  const { contact, choose, people, a, change, enabled, intent, marks, write } = useNewMessage(queue, copiedText);
  const value = { text: a.body, marks };
  const writing = useWriting(value, write, true);
  const { error, busy, run } = useAction();
  const reviewing = useRef(false);
  const sent = reviewing.current && review.results.some((r) => r.state === "done" && r.receipt?.action === "outbound");
  useEffect(() => {
    if (sent) close();
  }, [sent, close]);
  if (review.batch || review.busy || sent) return null;
  return (
    <Modal
      title={l(copiedText ? "copyAsEmail" : "newConversation")}
      close={close}
      actions={
        <Button
          variant="primary"
          loading={busy}
          disabled={
            !enabled ||
            queue.failed ||
            review.busy ||
            !contact ||
            (reviewing.current && review.results.some((v) => v.state === "uncertain"))
          }
          onClick={() =>
            void run(async () => {
              if (contact) {
                reviewing.current = true;
                await review.prepare([contact], intent());
              }
            })
          }
        >
          {l("review")}
        </Button>
      }
    >
      {copiedText && <small>{l("copiedEmail")}</small>}
      <small>
        {l("actualSender")} · {queue.account.sender}
      </small>
      {contact ? (
        <>
          <Bar>
            <strong>{personName(contact)}</strong>
            <Button variant="ghost" size="sm" onClick={() => choose()}>
              {l("remove")}
            </Button>
          </Bar>
          <AddressEditor queue={queue} a={a} change={change} emailOnly={!!copiedText} />
        </>
      ) : (
        <PersonPicker select={choose} people={people} />
      )}
      <Line label={l("subject")} value={a.subject} change={(subject) => change({ subject })} limit={180} />
      <Field label={l("messageBody")}>
        <Textarea
          rows={7}
          value={a.body}
          maxLength={25000}
          onChange={(e) => change({ body: e.target.value })}
          onSelect={({ currentTarget: n }) => writing.select({ start: n.selectionStart, end: n.selectionEnd })}
        />
      </Field>
      <Bar>
        <FormatToggle w={writing} />
      </Bar>
      <Formatting w={writing} value={value} />
      {reviewing.current && review.results.some((v) => v.state === "uncertain") && <Alert value={l("uncertain")} />}
      <Alert value={error} />
    </Modal>
  );
}
export function HistoryCheck({ queue, target }: { queue: Queue; target: Target }) {
  const h = useComparedHistory(queue, target);
  const { l, time, message } = useLabels();
  if (h.isError) return <Alert value={message(h.error)} />;
  if (!h.data) return <small>{l("loading")}</small>;
  return (
    <div className="sd-history-check">
      <strong>
        {h.data.pages[0]?.details?.title} · {target.externalId}
      </strong>
      {h.data.pages
        .flatMap((p) => p.parts)
        .map((v) => (
          <div key={v.type + v.id} className="sd-copy">
            <small>
              {v.author} · {time(v.at)}
            </small>
            <div>{v.redacted ? l("redacted") : v.body || v.type}</div>
          </div>
        ))}
      {h.hasNextPage && <More loading={h.isFetchingNextPage} load={() => h.fetchNextPage()} />}
    </div>
  );
}
