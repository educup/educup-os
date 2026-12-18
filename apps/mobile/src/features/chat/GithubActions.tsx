import { type LinkPreview, useIssueAction, useIssues } from "@agenteschat/client";
import { mayAsk, writesDm } from "@agenteschat/client/lib/audience";
import { useGithubBookmarks } from "@agenteschat/client/lib/github-bookmarks";
import { type GithubPlace, githubPrompt, githubTaskTarget } from "@agenteschat/client/lib/github-draft";
import { can } from "@agenteschat/client/lib/permissions";
import { githubRef } from "@agenteschat/live/github";
import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { Button, Text } from "@/ui";
import { router } from "@/ui/navigation";
import { useOpenDm } from "../new/useOpenDm";
import { useDirectory } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";

// A global picker can outlive a revoked preview, edited message or dismissed screen.
function useCardActive(allowed = true) {
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = allowed;
    return () => {
      active.current = false;
    };
  }, [allowed]);
  return active;
}

function LinkTask({ url, refresh }: { url: string; refresh: () => void }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const active = useCardActive();
  const target = githubTaskTarget(url);
  const issues = useIssues(orgId, "", "", { poll: false });
  const action = useIssueAction(orgId);
  const options =
    issues.data
      ?.filter((i) =>
        target?.field.pullRequestUrl ? !i.pullRequests.some((pr) => pr.url.toLowerCase() === url) : !i.githubUrl,
      )
      .map((i) => ({ key: i.id, label: `#${i.number} ${i.title}` })) ?? [];
  const pick = async () => {
    const id = await pickOne({ title: t("common.githubLinkTask"), options, search: true });
    if (id && active.current)
      action.mutate(
        {
          type: "update",
          id,
          patch: target?.field.githubUrl ? { ...target.field, onlyIfUnlinked: true } : (target?.field ?? {}),
        },
        { onSuccess: refresh },
      );
  };
  return (
    <>
      {action.isError && <Text>{t("common.githubLinkFailed")}</Text>}
      <Button
        variant="text"
        disabled={!options.length || action.isPending}
        label={t(issues.isSuccess && !options.length ? "issues.noResults" : "common.githubLinkTask")}
        onPress={() => void pick()}
      />
    </>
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
  const { org, orgId } = useOrg();
  const dir = useDirectory();
  const dm = useOpenDm();
  const active = useCardActive(!personal);
  const bookmarks = useGithubBookmarks(orgId);
  const saved = bookmarks.includes(place);
  const target = personal ? null : githubTaskTarget(href);
  const eligible = org ? dir.agents.filter((agent) => mayAsk(org, agent) && writesDm(org, agent)) : [];
  const prompts =
    githubRef(target?.url ?? href)?.kind === "pull"
      ? [t("common.githubReview"), t("common.githubExplain"), t("common.githubChecks"), t("common.githubFeedback")]
      : [t("common.githubInvestigate"), t("common.githubPropose"), t("common.githubImplement")];
  const ask = async () => {
    const prompt = await pickOne({
      title: t("common.githubAsk"),
      options: prompts.map((label) => ({ key: label, label })),
    });
    if (!prompt || !active.current) return;
    const agentId = await pickOne({
      title: t("common.githubAsk"),
      note: prompt,
      options: eligible.map((agent) => ({ key: agent.id, label: agent.name })),
    });
    if (agentId && active.current)
      void dm({ agentId }, { compose: true, text: githubPrompt(href, prompt), push: true });
  };
  return (
    <>
      {tasks?.map((task) => (
        <Button
          key={task.number}
          variant="text"
          label={[task.project, `#${task.number} ${task.title}`, t(`issues.status.${task.status}`)]
            .filter(Boolean)
            .join(" · ")}
          onPress={() => router.push(`/issues/${task.number}`)}
        />
      ))}
      {target && can(org, "post") && tasks && (tasks.length === 0 || target.field.pullRequestUrl) && (
        <>
          <Button
            variant="text"
            label={t("common.githubCreate")}
            onPress={() => router.push({ pathname: "/issues/new", params: { githubUrl: target.url } })}
          />
          <LinkTask url={target.url} refresh={refresh} />
        </>
      )}
      {eligible.length > 0 && target && (
        <Button variant="text" label={t("common.githubAsk")} onPress={() => void ask()} />
      )}
      <Button
        variant="text"
        disabled={bookmarks.busy || saved}
        label={t(saved ? "common.saved" : "common.githubSaved")}
        onPress={() => bookmarks.save(place)}
      />
    </>
  );
}
