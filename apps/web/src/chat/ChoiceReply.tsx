import { choiceReplyLine, choiceReplyRows } from "@agenteschat/client/lib/choices";
import { Icon } from "@agenteschat/ui";

/**
 * The person's picks on a choice card (ADR 0124), sent as their message: the check on the first line, then a line per
 * question, the question quiet and the answer standing out. A reply that doesn't carry them apart is one line.
 */
export function ChoiceReply({ body, meta }: { body: string; meta: Record<string, unknown> | undefined }) {
  const rows = choiceReplyRows(body, meta);
  return (
    <div className="choice-reply ac-iconline">
      <Icon name="check" size={14} />
      {rows ? (
        <span className="choice-reply__rows">
          {rows.map((r, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the card's questions in their order, never reordered
            <span key={i} className="choice-reply__row">
              <span className="choice-reply__asked">{r.question}</span> <b>{r.answer}</b>
            </span>
          ))}
        </span>
      ) : (
        <b>{choiceReplyLine(body)}</b>
      )}
    </div>
  );
}
