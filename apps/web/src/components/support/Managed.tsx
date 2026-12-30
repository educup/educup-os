import type { OpenCase, ReviewControl } from "@agenteschat/client/lib/support-desk";
import { impactView, type ManagedKind, managedGroups, useManagedEditor } from "@agenteschat/client/lib/support-managed";
import type { Details, Review } from "@agenteschat/client/lib/support-types";
import { Button, Icon, Locked } from "@agenteschat/ui";
import { useState } from "react";
import { Alert, Check, Choice, choiceOf, Line, Modal, named, Stack, useAction, useLabels } from "./common";

type Props = {
  item: OpenCase;
  data: Details;
  review: ReviewControl;
  close: () => void;
  back: () => void;
  disabled: boolean;
};
export function ManagedDialog(props: Props) {
  const { l } = useLabels();
  const [kind, pick] = useState<ManagedKind>();
  const groups = managedGroups(props.item.queue.account, props.data);
  if (kind && groups.some((g) => g.items.some((k) => k === kind)))
    return <Edit {...props} key={kind} kind={kind} back={() => pick(undefined)} />;
  return (
    <Modal
      title={l("supervisorTools")}
      close={props.close}
      description={l("chooseManaged")}
      actions={<Button onClick={props.back}>{l("back")}</Button>}
    >
      {groups.map((g) => (
        <section key={g.name} className="sd-tool-group" aria-label={l(g.name)}>
          <strong>{l(g.name)}</strong>
          <div className="sd-tool-options">
            {g.items.map((k) => (
              <Button
                key={k}
                disabled={props.disabled}
                variant="bare"
                className="sd-tool-row"
                data-destructive={k === "contactDelete" || k === "companyDelete" || k === "redact"}
                onClick={() => pick(k)}
              >
                <span>{l(k)}</span>
                <Icon name="chevronRight" size={16} />
              </Button>
            ))}
          </div>
        </section>
      ))}
    </Modal>
  );
}
function Edit({ kind, item, data, review, back, close, disabled }: Props & { kind: ManagedKind }) {
  const { l, time } = useLabels();
  const { controls, hint, warning, action, retry, failed } = useManagedEditor(item, data, kind, l, time);
  const { busy, run, error } = useAction();
  const prepare = async () => {
    if (!action || disabled) return;
    await review.prepare([item.query], action);
    close();
  };
  return (
    <Modal
      title={l(kind)}
      close={close}
      description={l(warning)}
      actions={
        <>
          <Button disabled={busy} onClick={back}>
            {l("back")}
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={disabled || !action || review.busy}
            onClick={() => void run(prepare)}
          >
            {l("review")}
          </Button>
        </>
      }
    >
      <Locked when={busy}>
        <Stack>
          {controls.map((c) => {
            switch (c.kind) {
              case "text":
                return (
                  <Line
                    key={c.title}
                    label={l(c.title)}
                    limit={c.max}
                    lines={c.multiline ? 3 : 0}
                    value={c.value}
                    change={c.change}
                  />
                );
              case "toggle":
                return (
                  <Check
                    key={c.title}
                    title={l(c.title)}
                    hint={c.hint ? l(c.hint) : undefined}
                    checked={c.value}
                    change={c.change}
                  />
                );
              case "select":
                return (
                  <Choice
                    key={c.title}
                    label={l(c.title)}
                    items={[choiceOf(l("select")), ...named(c.options)]}
                    value={c.value}
                    change={c.change}
                  />
                );
              case "copy":
                return (
                  <blockquote className="sd-original" key={c.title}>
                    {c.value}
                  </blockquote>
                );
              default:
                return null;
            }
          })}
          {hint && <small role="status">{l(hint)}</small>}
          {failed && <Button onClick={() => void retry()}>{l("retry")}</Button>}
          <Alert value={error} />
        </Stack>
      </Locked>
    </Modal>
  );
}
export function Impact({ entry }: { entry: Review }) {
  const { l, time } = useLabels();
  const view = impactView(entry, l);
  if (!view) return null;
  return (
    <div className="sd-impact">
      <p className={view.caution ? "sd-warning" : undefined}>{view.warning}</p>
      <strong>{view.subject}</strong>
      {view.at && <small>{time(view.at)}</small>}
      {view.destination && (
        <div>
          {l(entry.action.kind === "contactMerge" ? "mergeInto" : "destination")} · {view.destination}
        </div>
      )}
      {view.excerpt && <blockquote className="sd-original">{view.excerpt}</blockquote>}
      {(
        [
          ["managedMove", view.moves],
          ["managedBefore", view.before],
          ["managedAfter", view.after],
        ] as const
      ).map(([name, rows]) =>
        rows.length ? (
          <section key={name}>
            <strong>{l(name)}</strong>
            <dl className="sd-values">
              {rows.map(({ label, value }) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </section>
        ) : null,
      )}
    </div>
  );
}
