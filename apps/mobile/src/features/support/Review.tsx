import { reviewLabels } from "@agenteschat/client/lib/support-actions";
import type { Outcome, ReviewControl } from "@agenteschat/client/lib/support-desk";
import { impactView, reviewProblem } from "@agenteschat/client/lib/support-managed";
import type { Review as Entry, FileToSend } from "@agenteschat/client/lib/support-types";
import { Fragment, useState } from "react";
import { Button, GroupedField, GroupedList, Text } from "@/ui";
import { Body, Check, Facts, Heading, join, Notice, Stack, useAction, useLabels } from "./common";
import { Impact } from "./Managed";
import { StyledText } from "./Writing";

export function Review({
  control: c,
  finished,
  allowNext = false,
}: {
  control: ReviewControl;
  allowNext?: boolean;
  finished: (done: Outcome[], reviews: Entry[], advance?: boolean) => void;
}) {
  const { l, time, label } = useLabels();
  const { busy, error, run } = useAction();
  const reviews = c.batch?.reviews.map((v) => v.review) ?? [];
  const first = reviews[0];
  const [option, select] = useState<{ id: string; on: boolean }>();
  const [accepted, accept] = useState<string>();
  const impact = first && impactView(first, l);
  const needsCheck = !!impact?.caution && accepted !== first?.id;
  const offer =
    allowNext && reviews.length === 1 && first && (first.action.kind === "close" || first.action.kind === "snooze");
  const advance = !!(first && offer && (option?.id === first.id ? option.on : first.action.kind === "snooze"));
  return (
    <Stack>
      {c.batch ? (
        <>
          <Heading word="reviewChanges" />
          {reviews.map((r) => {
            const { to, cc, bcc } = reviewLabels(r);
            const { kind, body, marks, draftRevision: _revision, attachments, until, options, ...attrs } = r.action;
            return (
              <Fragment key={r.id}>
                <Body>
                  {join(
                    label(kind),
                    r.externalId,
                    r.title,
                    r.workspace,
                    r.channel === "chat" ? l("messenger") : r.channel,
                  )}
                </Body>
                <GroupedList>
                  <GroupedField
                    label={l(r.impact && r.audience === "workflow" ? "managedIdentity" : "actualSender")}
                    stacked
                  >
                    <Text selectable>{join(r.sender + " (ID " + r.senderId + ")", r.shared && l("sharedSender"))}</Text>
                  </GroupedField>
                  {r.audience === "customer" ? (
                    <GroupedField label={l("recipients")} stacked>
                      <Text selectable>{join(l("customer"), to)}</Text>
                    </GroupedField>
                  ) : r.audience === "intercom" ? (
                    <GroupedField label={l("destination")} stacked>
                      <Text>{l("noteInfo")}</Text>
                    </GroupedField>
                  ) : null}
                  {cc ? (
                    <GroupedField label={l("carbon")} stacked>
                      <Text selectable>{cc}</Text>
                    </GroupedField>
                  ) : null}
                  {bcc ? (
                    <GroupedField label={l("blind")} stacked>
                      <Text selectable>{bcc}</Text>
                    </GroupedField>
                  ) : null}
                </GroupedList>
                {r.audience === "customer" ? <Notice>{l("verifiedChange")}</Notice> : null}
                {kind === "reply" && r.headers?.length ? (
                  <Body>{join(l("originalHeaders"), r.headers.map((v) => join(v.type, v.email)).join(", "))}</Body>
                ) : null}
                {r.mergeTarget ? (
                  <Body>
                    {join(l("mergeWarning"), r.mergeTarget.title, r.mergeTarget.externalId, r.mergeTarget.channel)}
                  </Body>
                ) : null}
                {r.ticketType ? <Body>{join(r.ticketType, r.stateLabel?.name)}</Body> : null}
                {r.customerFields?.length || r.stateLabel?.external ? (
                  <Body>{join(l("visibleToCustomer"), r.stateLabel?.external, r.customerFields?.join(", "))}</Body>
                ) : null}
                {r.destination ? <Body>{join(l("destination"), r.destination)}</Body> : null}
                {typeof body === "string" && body ? (
                  <GroupedList>
                    <GroupedField label={l("messageBody")} stacked>
                      <StyledText text={body} marks={marks} />
                    </GroupedField>
                  </GroupedList>
                ) : null}
                {Array.isArray(attachments)
                  ? (attachments as FileToSend[]).map((f) => (
                      <Body key={f.name + f.data.length}>
                        {join(f.name, f.type, Math.ceil((f.data.length * 0.75) / 1024) + " KB")}
                      </Body>
                    ))
                  : null}
                {typeof until === "number" ? <Body>{join(l("until"), time(until))}</Body> : null}
                {Array.isArray(options) && options.length ? <Body>{join(l("quick"), options.join(" · "))}</Body> : null}
                {r.impact ? <Impact entry={r} /> : <Facts values={attrs} />}
              </Fragment>
            );
          })}
          {first && impact?.caution ? (
            <Check title={l("managedCheck")} value={!needsCheck} change={(v) => accept(v ? first.id : undefined)} />
          ) : null}
          {first && offer && (
            <Check title={l("nextAfterChange")} value={advance} change={(on) => select({ id: first.id, on })} />
          )}
          {first ? (
            <Button
              wide
              wrap
              variant={impact?.caution ? "text" : "primary"}
              danger={impact?.caution}
              disabled={c.busy || busy || needsCheck}
              label={join(
                l(
                  impact?.button ??
                    (first.audience === "customer"
                      ? "sendReply"
                      : first.audience === "intercom"
                        ? "sendNote"
                        : "confirm"),
                ),
                (reviews.length > 1 || !!c.batch?.errors.length) && reviews.length,
              )}
              onPress={() =>
                void run(async () => {
                  if (needsCheck) return;
                  const done = await c.confirm();
                  if (done) finished(done, reviews, advance);
                })
              }
            />
          ) : null}
        </>
      ) : null}
      {c.writing ? (
        <Notice>{l("pending")}</Notice>
      ) : c.busy || c.batch ? (
        <Button centered wrap variant="text" label={l("cancel")} onPress={c.cancel} />
      ) : null}
      {(c.batch?.errors ?? c.results).map((v) => (
        <Notice key={v.externalId}>
          {join(
            v.externalId,
            v.state === "blocked" ? l(reviewProblem(v.code)) : label(v.state),
            v.state !== "blocked" && v.code && label(v.code),
            v.receipt?.providerId,
            v.receipt?.reason,
          )}
        </Notice>
      ))}
      <Notice>{error}</Notice>
    </Stack>
  );
}
