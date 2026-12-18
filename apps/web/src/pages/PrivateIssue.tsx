import type { useProjectTitles } from "@agenteschat/client";
import { Button, Field, Input, Locked, Textarea } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";

type Actions = ReturnType<typeof useProjectTitles>["privateActions"];
export function PrivateIssue({ actions: a }: { actions: Actions }) {
  const { t } = useTranslation();
  const f = a.form;
  return (
    <div style={{ overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>
      {a.loading && <p role="status">{t("common.loading")}</p>}
      {a.denied && (
        <>
          <p role="alert">{t("githubApp.privateUnavailable")}</p>
          <Button type="button" onClick={a.retry}>
            {t("common.retry")}
          </Button>
        </>
      )}
      {f ? (
        <>
          <Locked when={a.saving}>
            {f.review ? (
              <>
                <p>{t("githubApp.privateConfirm")}</p>
                <p dir="auto">{f.preview.join("\n\n")}</p>
              </>
            ) : (
              <>
                <p>
                  <strong>{f.label}</strong>
                </p>
                {f.inputs.map((input) => (
                  <Field key={input.label} label={input.label}>
                    {input.multi ? (
                      <Textarea
                        rows={5}
                        autoComplete="off"
                        spellCheck={false}
                        maxLength={input.max}
                        value={input.value}
                        onChange={(e) => input.change(e.target.value)}
                      />
                    ) : (
                      <Input
                        autoComplete="off"
                        spellCheck={false}
                        maxLength={input.max}
                        value={input.value}
                        onChange={(e) => input.change(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") e.preventDefault();
                        }}
                      />
                    )}
                  </Field>
                ))}
                {f.options.map((o) => (
                  <Button
                    key={o.id}
                    type="button"
                    variant={o.checked ? "primary" : "ghost"}
                    aria-pressed={o.checked}
                    onClick={o.pick}
                  >
                    {o.name}
                  </Button>
                ))}
                {f.more && (
                  <Button type="button" onClick={f.more}>
                    {t("githubApp.privateMore")}
                  </Button>
                )}
              </>
            )}
            <Button
              type="button"
              variant="primary"
              disabled={!f.valid || a.saving}
              loading={a.saving}
              onClick={f.submit}
            >
              {t(f.review ? "githubApp.savePrivateTitle" : "githubApp.reviewPrivateTitle")}
            </Button>
          </Locked>
          <Button type="button" variant="ghost" onClick={f.back} disabled={a.saving}>
            {t("common.cancel")}
          </Button>
        </>
      ) : (
        <>
          {a.actions.map((action) =>
            !a.editable && action.id === "comment" ? null : (
              <div key={action.id}>
                {a.editable ? (
                  <Button variant="link" type="button" onClick={action.pick}>
                    {action.label}
                  </Button>
                ) : (
                  <strong>{action.label}</strong>
                )}
                {action.id !== "comment" && <p dir="auto">{action.value || t("githubApp.privateEmpty")}</p>}
              </div>
            ),
          )}
          {a.older && <p>{t("githubApp.privateOlder")}</p>}
          {a.comments?.map((c) => (
            <p key={c.id}>
              <strong>{c.author ? `@${c.author}` : t("githubApp.privateEmpty")}</strong>
              {" · "}
              <time dateTime={c.createdAt}>{new Date(c.createdAt).toLocaleString()}</time>
              {"\n"}
              {c.body}
            </p>
          ))}
          <Button type="button" variant="ghost" onClick={a.close}>
            {t("common.close")}
          </Button>
        </>
      )}
    </div>
  );
}
