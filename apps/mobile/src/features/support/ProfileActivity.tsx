import { type ProfileProps, useProfileActivity } from "@agenteschat/client/lib/support-profile";
import type { Contact } from "@agenteschat/client/lib/support-types";
import { Button, GroupedList, GroupedRow, SkeletonList } from "@/ui";
import { Body, join, Notice, Pick, Stack, useAction, useLabels } from "./common";

export function ProfileActivity(props: ProfileProps & { data: Contact }) {
  const { l, time, message } = useLabels();
  const view = useProfileActivity(props, props.data, l);
  const { run, error, busy } = useAction();
  if (!view.source) return null;
  const { remove, source } = view;
  const title = view.choices.length > 1 ? l("profileTimeline") : source.label;
  return (
    <Stack>
      <GroupedList>
        <GroupedRow label={title} labelLines={0} expanded={view.open} onPress={() => view.toggle(!view.open)} />
      </GroupedList>
      {view.open ? (
        <Stack>
          {view.choices.length > 1 ? (
            <Pick
              title={l("profileSource")}
              value={source.value}
              values={view.choices.map((v) => v.value)}
              display={(k) => view.choices.find((v) => v.value === k)?.label ?? k}
              change={view.choose}
              disabled={busy}
            />
          ) : null}
          {view.error ? <Notice>{message(view.error)}</Notice> : null}
          {error ? <Notice>{error}</Notice> : null}
          {!view.error && !view.entries.length ? view.loading ? <SkeletonList /> : <Body>{view.empty}</Body> : null}
          {view.entries.map((v) => (
            <Stack key={v.id}>
              {"role" in v ? (
                <GroupedList>
                  <GroupedRow
                    label={l("profileMergedHere")}
                    labelLines={0}
                    sub={join(time(v.at), l(v.role === "lead" ? "contactLead" : "contactUser"), v.id)}
                    subLines={0}
                  />
                </GroupedList>
              ) : (
                <>
                  <Notice>{join(v.author, time(v.at))}</Notice>
                  <Body>{v.body || l("empty")}</Body>
                  {v.truncated ? <Notice>{l("profileClipped")}</Notice> : null}
                  {remove && v.body && !v.truncated ? (
                    <Button
                      wrap
                      variant="text"
                      disabled={busy || view.loading}
                      label={l("reviewProfileDelete")}
                      onPress={() => void run(() => remove(v.id))}
                    />
                  ) : null}
                </>
              )}
            </Stack>
          ))}
          {view.more ? (
            <Button wrap variant="text" disabled={busy || view.loading} label={l("profileMore")} onPress={view.more} />
          ) : null}
          <Button
            wrap
            variant="text"
            disabled={busy || view.loading}
            label={l(view.error ? "retry" : "refresh")}
            onPress={view.refresh}
          />
        </Stack>
      ) : null}
    </Stack>
  );
}
