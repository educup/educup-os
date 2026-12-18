import { type LinkPreview, useIssueAction, useIssueColumns, useIssues, useSettled } from "@agenteschat/client";
import { mayAsk, writesDm } from "@agenteschat/client/lib/audience";
import { useGithubBookmarks } from "@agenteschat/client/lib/github-bookmarks";
import { type GithubPlace, githubPrompt, githubTaskTarget } from "@agenteschat/client/lib/github-draft";
import { can } from "@agenteschat/client/lib/permissions";
import { githubRef } from "@agenteschat/live/github";
import { Button, SearchField, Select } from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { AskAgentButton } from "@/components/AskAgentButton";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";

const CreateDialog = lazy(async () => ({ default: (await import("@/pages/NewIssueDialog")).NewIssueDialog }));

function CreateTask({ url, close }: { url: string; close: () => void }) {
  const columns = useIssueColumns(useOrg().org.id);
  return (
    <Suspense fallback={null}>
      <CreateDialog open columnId={null} columns={columns.data ?? []} githubUrl={url} onClose={close} />
    </Suspense>
  );
}

function LinkTask({ url, close }: { url: string; close: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const [q, set] = useState("");
  const target = githubTaskTarget(url);
  const issues = useIssues(org.id, useSettled(q, 200), "", { poll: false });
  const action = useIssueAction(org.id);
  const options = issues.data
    ?.filter((i) =>
      target?.field.pullRequestUrl ? !i.pullRequests.some((pr) => pr.url.toLowerCase() === url) : !i.githubUrl,
    )
    .slice(0, 10);
  return (
    <div className="github-links__picker">
      {action.isError && <span role="alert">{t("common.githubLinkFailed")}</span>}
      <SearchField
        value={q}
        onChange={(e) => set(e.target.value)}
        onClear={() => set("")}
        clearLabel={t("common.cancel")}
        aria-label={t("issues.search")}
        placeholder={t("issues.search")}
      />
      {options?.length === 0 && <span className="small muted">{t("issues.noResults")}</span>}
      {options?.map((task) => (
        <Button
          key={task.id}
          variant="ghost"
          disabled={action.isPending || issues.isPlaceholderData}
          onClick={() =>
            action.mutate(
              {
                type: "update",
                id: task.id,
                patch: target?.field.githubUrl ? { ...target.field, onlyIfUnlinked: true } : (target?.field ?? {}),
              },
              { onSuccess: close },
            )
          }
        >
          #{task.number} {task.title}
        </Button>
      ))}
      <Button variant="ghost" onClick={close}>
        {t("common.cancel")}
      </Button>
    </div>
  );
}

export function GithubActions({
  href,
  place,
  tasks,
  personal,
  refresh,
}: {
  href: string;
  place: GithubPlace;
  tasks: LinkPreview["githubTasks"];
  personal?: boolean;
  refresh: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { agents } = useDirectory(org.id);
  const [panel, show] = useState<"create" | "link" | "ask" | null>(null);
  const bookmarks = useGithubBookmarks(org.id);
  const saved = bookmarks.includes(place);
  const target = personal ? null : githubTaskTarget(href);
  const eligible = agents.filter((agent) => mayAsk(org, agent) && writesDm(org, agent));
  const prompts =
    githubRef(target?.url ?? href)?.kind === "pull"
      ? [t("common.githubReview"), t("common.githubExplain"), t("common.githubChecks"), t("common.githubFeedback")]
      : [t("common.githubInvestigate"), t("common.githubPropose"), t("common.githubImplement")];
  const [choice, choose] = useState("0");
  const prompt = prompts[Number(choice)] ?? prompts[0] ?? "";
  const close = () => {
    show(null);
    refresh();
  };
  return (
    <>
      {tasks?.map((task) => (
        <Link key={task.number} to="/org/$orgId/issues/$number" params={{ orgId: org.id, number: String(task.number) }}>
          {[task.project, "#" + task.number + " " + task.title, t(`issues.status.${task.status}`)]
            .filter(Boolean)
            .join(" · ")}
        </Link>
      ))}
      {target && can(org, "post") && tasks && (tasks.length === 0 || target.field.pullRequestUrl) && (
        <>
          <Button variant="ghost" onClick={() => show("create")}>
            {t("common.githubCreate")}
          </Button>
          <Button variant="ghost" onClick={() => show("link")}>
            {t("common.githubLinkTask")}
          </Button>
        </>
      )}
      {eligible.length > 0 && target && (
        <Button variant="ghost" aria-expanded={panel === "ask"} onClick={() => show(panel === "ask" ? null : "ask")}>
          {t("common.githubAsk")}
        </Button>
      )}
      <Button variant="ghost" disabled={bookmarks.busy || saved} onClick={() => bookmarks.save(place)}>
        {t(saved ? "common.saved" : "common.githubSaved")}
      </Button>
      {panel === "ask" && (
        <Select
          aria-label={t("common.githubAsk")}
          value={choice}
          onValueChange={choose}
          options={prompts.map((label, index) => ({ value: String(index), label }))}
        />
      )}
      {panel === "ask" &&
        eligible.map((agent) => (
          <AskAgentButton key={agent.id} agent={agent} draft={githubPrompt(href, prompt)} variant="ghost" />
        ))}
      {panel === "create" && target && <CreateTask url={target.url} close={close} />}
      {panel === "link" && target && <LinkTask url={target.url} close={close} />}
    </>
  );
}
