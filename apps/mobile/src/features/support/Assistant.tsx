import {
  type Assistance,
  actionLabel,
  canAsk,
  caseActions,
  editingChoices,
  forCustomer,
  languageChoices,
  pendingLabel,
  resultLabel,
  rewrites,
} from "@agenteschat/client/lib/support-assistance";
import { View } from "react-native";
import { Button, GroupedList, GroupedRow, Sheet, SheetBar, SkeletonList, Text } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { TextArea } from "../shared/TextArea";
import { Body, Check, Field, Heading, join, Notice, Pick, Stack, useLabels } from "./common";

function Start({ help: h }: { help: Assistance }) {
  const { l, time } = useLabels();
  const draft = h.reply.text;
  return (
    <>
      <Notice>
        {l("aiPrivate")} {l("aiSource")}
      </Notice>
      {h.canReply || h.prepared ? (
        <>
          <Heading word="aiWrite" />
          <GroupedList>
            {h.prepared ? (
              <GroupedRow
                label={l("draftReady")}
                icon="sparkle"
                sub={join(h.prepared.name, time(h.prepared.at))}
                onPress={h.preview}
                chevron
              />
            ) : null}
            {h.canReply ? <GroupedRow label={l("aiDraft")} icon="reply" onPress={() => void h.quick("draft")} /> : null}
            {h.canReply && draft.trim() ? (
              <GroupedRow label={l("aiImprove")} icon="sparkle" chevron onPress={() => h.open("improve", draft)} />
            ) : null}
            {h.canReply && draft.trim() ? (
              <GroupedRow
                label={l("aiTranslateReply")}
                icon="globe"
                chevron
                onPress={() => h.open("translateReply", draft)}
              />
            ) : null}
            {h.canReply ? (
              <GroupedRow label={l("aiGuide")} icon="note" chevron onPress={() => h.open("draft", "")} />
            ) : null}
          </GroupedList>
        </>
      ) : null}
      <Heading word="aiCase" />
      <GroupedList>
        {caseActions.map((action) => (
          <GroupedRow
            key={action}
            icon={action === "summarize" ? "list" : action === "investigate" ? "search" : "check"}
            label={l(actionLabel[action])}
            onPress={() => void h.quick(action)}
          />
        ))}
        <GroupedRow label={l("aiTranslate")} icon="globe" onPress={h.translate} chevron />
      </GroupedList>
      <Heading word="aiQuestion" />
      <TextArea
        accessibilityLabel={l("aiQuestion")}
        placeholder={l("aiExample")}
        value={h.question}
        onChangeText={h.write}
        minHeight={72}
        limit={{ max: 25000 }}
      />
      <Check title={l("aiContext")} value={h.context} hint={h.context ? undefined : l("aiOnlyText")} change={h.share} />
      <Button
        wide
        wrap
        label={l("aiAsk")}
        icon="sparkle"
        variant="primary"
        disabled={!canAsk(h.askQuestion)}
        onPress={() => void h.run(h.askQuestion)}
      />
    </>
  );
}

function Write({ help: h }: { help: Assistance }) {
  const { l } = useLabels();
  const { form, input } = h;
  if (!form || !input) return null;
  const translate = input.question.task === "translate";
  const choices = languageChoices(l, form.action, form.include);
  const prompt = l(translate ? "aiTranslationText" : form.action === "draft" ? "aiGuideHint" : "aiReplyText");
  return (
    <>
      <Heading word={actionLabel[form.action]} />
      <Text variant="caption" tone="muted">
        {prompt}
      </Text>
      <TextArea
        accessibilityLabel={prompt}
        placeholder={form.action === "draft" ? l("aiGuideExample") : undefined}
        value={form.text}
        onChangeText={(text) => h.update({ text })}
        limit={{ max: 25000 }}
      />
      {form.action === "improve" ? (
        <Pick
          title={l("aiHow")}
          values={editingChoices}
          value={form.rewrite ?? "clearer"}
          display={(key) => l(key)}
          change={(key) => h.update({ rewrite: key === "clearer" ? undefined : key })}
        />
      ) : null}
      <Pick
        title={l(translate ? "aiTranslateTo" : "aiLanguage")}
        values={choices.map((o) => o.value)}
        display={(code) => choices.find((o) => o.value === code)?.label ?? l("otherLanguage")}
        value={form.language}
        change={(language) => h.update({ language })}
      />
      {form.language === "other" ? (
        <Field title={l("otherLanguage")} value={form.custom} change={(custom) => h.update({ custom })} limit={64} />
      ) : null}
      {form.action === "draft" ? (
        <Check title={l("aiContext")} value={form.include} change={(include) => h.update({ include })} />
      ) : null}
      {h.examples.length ? (
        <>
          <Pick
            title={l("aiStyle")}
            values={["-", ...h.examples.map((p) => "ex:" + p.id)]}
            value={h.example ? "ex:" + h.example.id : "-"}
            change={(v) => h.update({ example: v === "-" ? undefined : v.slice(3) })}
            display={(v) => {
              const p = h.examples.find((p) => "ex:" + p.id === v);
              return p ? join(p.author, p.body.replace(/\s+/g, " ").slice(0, 72)) : l("aiNoStyle");
            }}
          />
          {h.example ? (
            <>
              <Notice>{l("aiStyleHint")}</Notice>
              <Body>{h.example.body}</Body>
            </>
          ) : null}
        </>
      ) : null}
      <Notice>{l(form.include ? "aiSource" : "aiOnlyText")}</Notice>
      <Button
        wide
        wrap
        variant="primary"
        icon="sparkle"
        label={l(translate ? "translate" : form.action === "draft" ? "aiDraft" : "improve")}
        disabled={!canAsk(input)}
        onPress={() => void h.run(input)}
      />
      {h.previous ? <Button size="sm" variant="text" icon="undo" label={l("aiPrevious")} onPress={h.revert} /> : null}
    </>
  );
}

function Result({ help: h, apply }: { help: Assistance; apply: () => void }) {
  const { l, time } = useLabels();
  const r = h.result;
  if (!r) return null;
  const reply = forCustomer(r.action);
  return (
    <>
      <Heading word={resultLabel[r.action]} />
      {r.action === "mention" ? <Notice>{h.question}</Notice> : null}
      <Notice>{join(l("assistant"), r.name, r.automatic && time(r.automatic), !reply && l("aiPrivateResult"))}</Notice>
      <Body>{r.text}</Body>
      {r.clipped ? <Notice>{l("clipped")}</Notice> : null}
      {h.draftFromCase ? (
        <Button variant="secondary" wrap icon="reply" label={l("aiDraft")} onPress={() => void h.quick("draft")} />
      ) : null}
      {reply && h.canReply ? (
        <>
          <Notice>{l("draftReview")}</Notice>
          {h.draftChanged ? <Text accessibilityLiveRegion="polite">{l("aiChanged")}</Text> : null}
          {h.reply.text.trim() ? (
            <>
              <Heading word="aiExisting" />
              <Body>{h.reply.text}</Body>
            </>
          ) : null}
          {h.reply.conflict ? <Notice>{l("conflict")}</Notice> : null}
          <Button
            wide
            variant="primary"
            wrap
            label={l(h.reply.text.trim() ? "replaceReply" : "aiUse")}
            disabled={!h.enabled || h.reply.text === r.text}
            onPress={apply}
          />
          <Heading word="aiAdjust" />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE[2] }}>
            {rewrites.map((kind) => (
              <Button key={kind} size="sm" variant="secondary" label={l(kind)} onPress={() => void h.rewrite(kind)} />
            ))}
            <Button size="sm" variant="text" icon="globe" label={l("translate")} onPress={h.translateResult} />
          </View>
          {h.previous ? (
            <Button size="sm" icon="undo" label={l("aiPrevious")} variant="text" onPress={h.revert} />
          ) : null}
        </>
      ) : null}
    </>
  );
}

export function Assistant({
  help: h,
  open,
  close,
  apply,
  refresh,
}: {
  help: Assistance;
  open: boolean;
  close: () => void;
  apply: () => void;
  refresh: () => void;
}) {
  const { l } = useLabels();
  return (
    <Sheet open={open} onClose={close} detents={[0.85, 1]} header={<SheetBar title={l("aiHelp")} onClose={close} />}>
      {!h.active ? (
        <Stack>
          <Notice>{l("aiStale")}</Notice>
          <Button wrap label={l("refreshCase")} onPress={refresh} variant="secondary" />
        </Stack>
      ) : h.pending ? (
        <Stack>
          <Text accessibilityLiveRegion="polite">{l(pendingLabel[h.pending.question.task])}</Text>
          <SkeletonList rows={2} />
          <Button wrap label={l("cancel")} onPress={h.stop} variant="text" />
        </Stack>
      ) : h.failure ? (
        <Stack>
          <Text accessibilityRole="alert">{l(h.failure.message)}</Text>
          {h.failure.message === "aiStale" ? (
            <Button wide wrap variant="primary" label={l("refreshCase")} onPress={refresh} />
          ) : h.failure.message === "aiFailed" ? (
            <Button
              wide
              wrap
              variant="primary"
              label={l("retry")}
              onPress={() => h.failure && void h.run(h.failure.request)}
            />
          ) : null}
          <Button wrap variant="text" label={l("back")} onPress={h.stop} />
        </Stack>
      ) : h.result || h.form ? (
        <>
          <Button wrap label={l("aiHome")} icon="left" variant="text" size="sm" onPress={h.home} />
          {h.result ? <Result help={h} apply={apply} /> : <Write help={h} />}
        </>
      ) : (
        <Start help={h} />
      )}
    </Sheet>
  );
}
