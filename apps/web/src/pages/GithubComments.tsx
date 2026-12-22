import { useGithubComments, useTaskRepository } from "@agenteschat/client";
import { Button, Textarea } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";

/** The panel of a public project's issue. In a project shared as tasks its comments are in the conversation (ADR 0328). */
export function GithubComments({ id, projectId }: { id: string; projectId?: string }) {
  const { org, me } = useOrg();
  if (useTaskRepository(org.id, projectId).shared) return null;
  return <External key={JSON.stringify([id, org.id, me.user.id])} orgId={org.id} id={id} />;
}

function External({ orgId, id }: { orgId: string; id: string }) {
  const { t, i18n } = useTranslation();
  const [open, toggle] = useState(false);
  const c = useGithubComments(orgId, id, open);
  const busy = c.state === "sending";
  return (
    <section className="github-comments">
      <Button
        variant="ghost"
        aria-expanded={open}
        disabled={busy}
        onClick={() => {
          c.cancel();
          toggle(!open);
        }}
      >
        {t("common.githubExternal")}
      </Button>
      {open && (
        <>
          <Button variant="ghost" disabled={busy} onClick={c.refresh}>
            {t("common.reload")}
          </Button>
          {c.loaded && !c.url && <p className="small muted">{t("common.githubUnavailable")}</p>}
          {c.url && (
            <>
              <div className="github-comments__feed">
                {c.comments.map((comment) => (
                  <article key={comment.id}>
                    <a href={comment.url} target="_blank" rel="noopener noreferrer">
                      @{comment.author} · {new Date(comment.createdAt).toLocaleString(i18n.language)}
                    </a>
                    <p>{comment.body}</p>
                  </article>
                ))}
              </div>
              <p>
                <a href={c.url} target="_blank" rel="noopener noreferrer">
                  {t("common.githubAudience", { url: c.url })}
                </a>
              </p>
              {c.confirmed ? (
                <>
                  <p>{c.body.trim()}</p>
                  <Button disabled={busy} onClick={c.cancel}>
                    {t("common.cancel")}
                  </Button>
                  <Button disabled={busy} onClick={() => void c.publish()}>
                    {t("common.githubPublish")}
                  </Button>
                </>
              ) : (
                <>
                  <Textarea
                    aria-label={t("common.githubExternal")}
                    value={c.body}
                    maxLength={8000}
                    onChange={(e) => c.edit(e.target.value)}
                    disabled={busy}
                  />
                  <Button disabled={!c.allowed} onClick={c.confirm}>
                    {t("common.githubConfirm")}
                  </Button>
                </>
              )}
            </>
          )}
          {c.state === "uncertain" && <p role="alert">{t("common.githubUnconfirmed")}</p>}
          {c.state === "sent" && <p role="status">{t("common.githubPublished")}</p>}
        </>
      )}
    </section>
  );
}
