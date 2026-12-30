import type { OpenCase, ReviewControl } from "@agenteschat/client/lib/support-desk";
import { impactView, type ManagedKind, managedGroups, useManagedEditor } from "@agenteschat/client/lib/support-managed";
import type { Details, Review } from "@agenteschat/client/lib/support-types";
import { useState } from "react";
import { Button, GroupedField, GroupedList, GroupedRow, Locked, Text } from "@/ui";
import { Body, Check, Field, Heading, Notice, Pick, Stack, useAction, useLabels } from "./common";

type Props = { item: OpenCase; data: Details; control: ReviewControl; back: () => void; disabled: boolean };
export function Supervisor(props: Props) {
  const { l } = useLabels();
  const [kind, pick] = useState<ManagedKind>();
  const groups = managedGroups(props.item.queue.account, props.data);
  if (kind && groups.some((g) => g.items.some((k) => k === kind)))
    return <Edit key={kind} {...props} kind={kind} back={() => pick(undefined)} />;
  return (
    <Stack>
      <Button wrap variant="text" onPress={props.back} label={l("allCaseActions")} />
      <Heading word="supervisorTools" />
      <Notice>{l("chooseManaged")}</Notice>
      {groups.map((g) => (
        <Stack key={g.name}>
          <Heading word={g.name} />
          <GroupedList>
            {g.items.map((k) => (
              <GroupedRow
                key={k}
                label={l(k)}
                chevron
                labelLines={0}
                disabled={props.disabled}
                onPress={() => pick(k)}
              />
            ))}
          </GroupedList>
        </Stack>
      ))}
    </Stack>
  );
}
function Edit({ kind, item, data, control, back, disabled }: Props & { kind: ManagedKind }) {
  const { l, time } = useLabels();
  const { controls, hint, warning, action, retry, failed } = useManagedEditor(item, data, kind, l, time);
  const { busy, run, error } = useAction();
  return (
    <Stack>
      <Button variant="text" wrap label={l("otherTools")} disabled={busy} onPress={back} />
      <Heading word={kind} />
      <Notice>{l(warning)}</Notice>
      <Locked when={busy}>
        <Stack>
          {controls.map((c) => {
            switch (c.kind) {
              case "text":
                return (
                  <Field
                    key={c.title}
                    title={l(c.title)}
                    value={c.value}
                    change={c.change}
                    limit={c.max}
                    multi={!!c.multiline}
                  />
                );
              case "toggle":
                return (
                  <Check
                    key={c.title}
                    title={l(c.title)}
                    hint={c.hint ? l(c.hint) : undefined}
                    value={c.value}
                    change={c.change}
                  />
                );
              case "select":
                return (
                  <Pick
                    key={c.title}
                    title={l(c.title)}
                    values={c.options.map((o) => o.id)}
                    value={c.value}
                    display={(id) => c.options.find((o) => o.id === id)?.name ?? l("select")}
                    change={c.change}
                  />
                );
              case "copy":
                return <Body key={c.title}>{c.value}</Body>;
              default:
                return null;
            }
          })}
          {hint ? <Notice>{l(hint)}</Notice> : null}
          {failed ? <Button wrap variant="text" label={l("retry")} onPress={() => void retry()} /> : null}
          <Notice>{error}</Notice>
        </Stack>
      </Locked>
      <Button
        wide
        wrap
        variant="primary"
        loading={busy}
        disabled={disabled || !action || control.busy}
        onPress={() => {
          if (action && !disabled) void run(() => control.prepare([item.query], action));
        }}
        label={l("review")}
      />
    </Stack>
  );
}
export function Impact({ entry }: { entry: Review }) {
  const { l, time } = useLabels();
  const view = impactView(entry, l);
  if (!view) return null;
  return (
    <Stack>
      <Text tone={view.caution ? "danger" : "muted"}>{view.warning}</Text>
      <Body>{view.subject}</Body>
      {view.at ? <Notice>{time(view.at)}</Notice> : null}
      {view.destination ? (
        <GroupedList>
          <GroupedField stacked label={l(entry.action.kind === "contactMerge" ? "mergeInto" : "destination")}>
            <Text selectable>{view.destination}</Text>
          </GroupedField>
        </GroupedList>
      ) : null}
      {view.excerpt ? <Body>{view.excerpt}</Body> : null}
      {(
        [
          ["managedMove", view.moves],
          ["managedBefore", view.before],
          ["managedAfter", view.after],
        ] as const
      ).map(([name, rows]) =>
        rows.length ? (
          <Stack key={name}>
            <Heading word={name} />
            <GroupedList>
              {rows.map(({ label, value }) => (
                <GroupedField key={label} label={label} stacked>
                  <Text selectable>{value}</Text>
                </GroupedField>
              ))}
            </GroupedList>
          </Stack>
        ) : null,
      )}
    </Stack>
  );
}
