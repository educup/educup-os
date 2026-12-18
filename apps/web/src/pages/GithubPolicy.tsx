import type { Issue } from "@agenteschat/client";
import { githubStateKey } from "@agenteschat/client/lib/github-filters";
import { policies, useGithubPolicy } from "@agenteschat/client/lib/github-policy";
import { can } from "@agenteschat/client/lib/permissions";
import { Button, Input, Select } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { ProjectTitles } from "./IssueProjects";

export function GithubPolicy({ issue }: { issue: Issue }) {
  const { org } = useOrg();
  const c = useGithubPolicy(org.id, issue);
  const { t } = useTranslation();
  if (!can(org, "post")) return null;
  return (
    <div>
      <Button variant="ghost" aria-expanded={c.open} onClick={c.show}>
        {t("common.githubPrAdd")}
      </Button>
      {c.open && (
        <div className="github-links__picker">
          <span>{t("common.githubPolicy")}</span>
          <Select
            aria-label={t("common.githubPolicy")}
            value={c.current}
            disabled={c.busy}
            onValueChange={c.choose}
            options={policies.map((value) => ({ value, label: t(`common.githubPolicy_${value}`) }))}
          />
          <span className="small muted">{t("common.githubPolicyNote")}</span>
          <Input
            type="url"
            value={c.url}
            aria-label={t("common.githubPrAdd")}
            onChange={(e) => c.setUrl(e.target.value)}
            placeholder="https://github.com/org/repo/pull/123"
          />
          {c.url && !c.valid && <span role="alert">{t("common.githubPrInvalid")}</span>}
          {c.failed && <span role="alert">{t("common.githubLinkFailed")}</span>}
          <Button disabled={!c.valid || c.busy} onClick={c.link}>
            {t("common.githubPrAdd")}
          </Button>
        </div>
      )}
    </div>
  );
}

export function GithubHealth({ issue }: { issue: Issue }) {
  const { org } = useOrg();
  const { t, i18n } = useTranslation();
  const [open, show] = useState(false);
  const sync = issue.githubSync;
  if (!sync) return null;
  return (
    <div>
      <p>
        {[
          t("issues.github.label"),
          sync.draft ? t("githubApp.draft") : null,
          t(githubStateKey(sync.state)),
          sync.lastSuccess
            ? t("common.githubLastSuccess", { date: new Date(sync.lastSuccess).toLocaleString(i18n.language) })
            : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {(sync.state === "error" || sync.state === "conflict") && <p>{t("common.githubSyncHint")}</p>}
      {org && issue.project && can(org, "manage_connectors") && (
        <>
          <Button aria-expanded={open} variant="ghost" onClick={() => show(!open)}>
            {t("common.githubManage")}
          </Button>
          {open && <ProjectTitles key={issue.project.id} projectId={issue.project.id} orgId={org.id} />}
        </>
      )}
    </div>
  );
}
