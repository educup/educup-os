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
import { Button, Disclosure, Field, Icon, Skeleton, SkeletonGroup, Textarea } from "@agenteschat/ui";
import { useLayoutEffect, useRef } from "react";
import { Bar, Check, Choice, Line, Stack, useLabels } from "./common";

function Start({ help: h }: { help: Assistance }) {
  const { l } = useLabels();
  const draft = h.reply.text;
  const ask = () => void h.run(h.askQuestion);
  return (
    <>
      <div className="sd-ai-hint">
        <Icon name="lock" size={16} />
        <span>
          {l("aiPrivate")} {l("aiSource")}
        </span>
      </div>
      {(h.canReply || h.prepared) && (
        <div className="sd-ai-block">
          <h3>{l("aiWrite")}</h3>
          {h.prepared ? (
            <Button block wrap variant="well" icon="sparkle" onClick={h.preview}>
              {l("draftReady")}
            </Button>
          ) : null}
          {h.canReply && (
            <>
              <Button
                className="sd-ai-choice"
                variant="ghost"
                icon="reply"
                block
                wrap
                onClick={() => void h.quick("draft")}
              >
                {l("aiDraft")}
              </Button>
              {draft.trim() && (
                <Button
                  className="sd-ai-choice"
                  variant="ghost"
                  icon="edit"
                  block
                  wrap
                  onClick={() => h.open("improve", draft)}
                >
                  {l("aiImprove")}
                </Button>
              )}
              {draft.trim() && (
                <Button
                  className="sd-ai-choice"
                  variant="ghost"
                  icon="globe"
                  block
                  wrap
                  onClick={() => h.open("translateReply", draft)}
                >
                  {l("aiTranslateReply")}
                </Button>
              )}
              <Button
                className="sd-ai-choice"
                variant="ghost"
                icon="note"
                block
                wrap
                onClick={() => h.open("draft", "")}
              >
                {l("aiGuide")}
              </Button>
            </>
          )}
        </div>
      )}
      <div className="sd-ai-block">
        <h3>{l("aiCase")}</h3>
        {caseActions.map((action) => (
          <Button
            key={action}
            className="sd-ai-choice"
            variant="ghost"
            block
            wrap
            icon={action === "summarize" ? "list" : action === "investigate" ? "search" : "arrowRight"}
            onClick={() => void h.quick(action)}
          >
            {l(actionLabel[action])}
          </Button>
        ))}
        <Button className="sd-ai-choice" variant="ghost" block wrap icon="globe" onClick={h.translate}>
          {l("aiTranslate")}
        </Button>
      </div>
      <div className="sd-ai-question">
        <Field label={l("aiQuestion")}>
          <Textarea
            value={h.question}
            placeholder={l("aiExample")}
            rows={3}
            maxLength={25000}
            onChange={(e) => h.write(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
                e.preventDefault();
                ask();
              }
            }}
          />
        </Field>
        <Check
          title={l("aiContext")}
          checked={h.context}
          hint={h.context ? undefined : l("aiOnlyText")}
          change={h.share}
        />
        <Button size="sm" icon="sparkle" variant="primary" disabled={!canAsk(h.askQuestion)} onClick={ask}>
          {l("aiAsk")}
        </Button>
      </div>
    </>
  );
}

function Write({ help: h }: { help: Assistance }) {
  const { l } = useLabels();
  const { form, input } = h;
  if (!form || !input) return null;
  const translate = input.question.task === "translate";
  return (
    <Stack>
      <h3>{l(actionLabel[form.action])}</h3>
      <Line
        label={l(translate ? "aiTranslationText" : form.action === "draft" ? "aiGuideHint" : "aiReplyText")}
        lines={5}
        value={form.text}
        limit={25000}
        change={(text) => h.update({ text })}
      />
      {form.action === "draft" && <small>{l("aiGuideExample")}</small>}
      {form.action === "improve" && (
        <Choice
          label={l("aiHow")}
          items={editingChoices.map((value) => ({ value, label: l(value) }))}
          value={form.rewrite ?? "clearer"}
          change={(key) => h.update({ rewrite: rewrites.find((v) => v === key) })}
        />
      )}
      <Choice
        label={l(translate ? "aiTranslateTo" : "aiLanguage")}
        items={languageChoices(l, form.action, form.include)}
        value={form.language}
        change={(language) => h.update({ language })}
      />
      {form.language === "other" && (
        <Line label={l("otherLanguage")} value={form.custom} change={(custom) => h.update({ custom })} limit={64} />
      )}
      {form.action === "draft" && (
        <Check title={l("aiContext")} checked={form.include} change={(include) => h.update({ include })} />
      )}
      {!!h.examples.length && (
        <>
          <Choice
            label={l("aiStyle")}
            items={[
              { value: "-", label: l("aiNoStyle") },
              ...h.examples.map((p) => ({
                value: "ex:" + p.id,
                label: [p.author, p.body.replace(/\s+/g, " ").slice(0, 72)].filter(Boolean).join(" · "),
              })),
            ]}
            value={h.example ? "ex:" + h.example.id : "-"}
            change={(v) => h.update({ example: v === "-" ? undefined : v.slice(3) })}
          />
          {h.example && (
            <div className="sd-ai-block">
              <small>{l("aiStyleHint")}</small>
              <Disclosure summary={l("preview")}>
                <p className="sd-copy">{h.example.body}</p>
              </Disclosure>
            </div>
          )}
        </>
      )}
      <small>{l(form.include ? "aiSource" : "aiOnlyText")}</small>
      <Button variant="primary" icon="sparkle" block wrap disabled={!canAsk(input)} onClick={() => void h.run(input)}>
        {l(translate ? "translate" : form.action === "draft" ? "aiDraft" : "improve")}
      </Button>
      {h.previous && (
        <Button size="sm" variant="ghost" icon="undo" onClick={h.revert}>
          {l("aiPrevious")}
        </Button>
      )}
    </Stack>
  );
}

function Result({ help: h, apply }: { help: Assistance; apply: () => void }) {
  const { l, time } = useLabels();
  const { result: r } = h;
  if (!r) return null;
  const reply = forCustomer(r.action);
  return (
    <Stack>
      <div className="sd-ai-block">
        <h3>{l(resultLabel[r.action])}</h3>
        <small>
          {l("assistant")} · {r.name}
          {r.automatic && ` · ${time(r.automatic)}`}
        </small>
      </div>
      {r.action === "mention" && <blockquote className="sd-ai-quoted">{h.question}</blockquote>}
      <div className="sd-ai-result">
        <div className="sd-ai-hint">
          <Icon name={reply ? "reply" : "lock"} size={16} />
          <span>{l(reply ? "draftReview" : "aiPrivateResult")}</span>
        </div>
        <p className="sd-copy" dir="auto">
          {r.text}
        </p>
        {r.clipped && <small className="sd-warning">{l("clipped")}</small>}
      </div>
      {h.draftFromCase && (
        <Button variant="well" block wrap icon="reply" onClick={() => void h.quick("draft")}>
          {l("aiDraft")}
        </Button>
      )}
      {reply && h.canReply && (
        <>
          {h.draftChanged && (
            <small className="sd-warning" role="status">
              {l("aiChanged")}
            </small>
          )}
          {h.reply.text.trim() && (
            <Disclosure summary={l("aiExisting")}>
              <p className="sd-copy" dir="auto">
                {h.reply.text}
              </p>
            </Disclosure>
          )}
          {h.reply.conflict && <small className="sd-warning">{l("conflict")}</small>}
          <Button
            block
            wrap
            variant="primary"
            icon="edit"
            disabled={!h.enabled || h.reply.text === r.text}
            onClick={apply}
          >
            {l(h.reply.text.trim() ? "replaceReply" : "aiUse")}
          </Button>
          <div className="sd-ai-block">
            <h3>{l("aiAdjust")}</h3>
            <Bar>
              {rewrites.map((kind) => (
                <Button size="sm" variant="well" key={kind} onClick={() => void h.rewrite(kind)}>
                  {l(kind)}
                </Button>
              ))}
              <Button size="sm" icon="globe" variant="ghost" onClick={h.translateResult}>
                {l("translate")}
              </Button>
            </Bar>
          </div>
          {h.previous && (
            <Button size="sm" variant="ghost" icon="undo" onClick={h.revert}>
              {l("aiPrevious")}
            </Button>
          )}
        </>
      )}
    </Stack>
  );
}

export function Assistant({ help: h, apply, refresh }: { help: Assistance; apply: () => void; refresh: () => void }) {
  const { l } = useLabels();
  const root = useRef<HTMLElement>(null);
  const firstVisit = useRef(true);
  const page = !h.active
    ? "stale"
    : h.pending
      ? "pending"
      : h.failure
        ? "error"
        : h.result
          ? "answer"
          : (h.form?.action ?? "home");
  useLayoutEffect(() => {
    const parent = root.current?.closest(".sd-side-scroll");
    if (parent) parent.scrollTop = 0;
    // A slow answer can finish while the operator is editing a reply.
    const active = document.activeElement;
    if (firstVisit.current || active === document.body || root.current?.contains(active)) {
      const field = page === "draft" ? root.current?.querySelector("textarea") : undefined;
      (field ?? root.current)?.focus({ preventScroll: true });
    }
    firstVisit.current = false;
  }, [page]);
  return (
    <section className="sd-ai" tabIndex={-1} ref={root} aria-label={l("aiHelp")}>
      {!h.active ? (
        <Stack>
          <p>{l("aiStale")}</p>
          <Button icon="refresh" onClick={refresh}>
            {l("refreshCase")}
          </Button>
        </Stack>
      ) : h.pending ? (
        <Stack>
          <SkeletonGroup className="sd-ai-block" label={l(pendingLabel[h.pending.question.task])}>
            <h3>{l(actionLabel[h.pending.action])}</h3>
            <small>{l(pendingLabel[h.pending.question.task])}</small>
            <Skeleton width="94%" />
            <Skeleton width="79%" />
            <Skeleton width="42%" />
          </SkeletonGroup>
          <Button size="sm" onClick={h.stop}>
            {l("cancel")}
          </Button>
        </Stack>
      ) : h.failure ? (
        <Stack>
          <p role="alert">{l(h.failure.message)}</p>
          <Bar>
            {h.failure.message === "aiStale" && (
              <Button variant="primary" icon="refresh" onClick={refresh}>
                {l("refreshCase")}
              </Button>
            )}
            {h.failure.message === "aiFailed" && (
              <Button variant="primary" onClick={() => h.failure && void h.run(h.failure.request)}>
                {l("retry")}
              </Button>
            )}
            <Button variant="ghost" onClick={h.stop}>
              {l("back")}
            </Button>
          </Bar>
        </Stack>
      ) : h.result || h.form ? (
        <>
          <div>
            <Button icon="chevronLeft" size="sm" variant="ghost" onClick={h.home}>
              {l("aiHome")}
            </Button>
          </div>
          {h.result ? <Result help={h} apply={apply} /> : <Write help={h} />}
        </>
      ) : (
        <Start help={h} />
      )}
    </section>
  );
}
