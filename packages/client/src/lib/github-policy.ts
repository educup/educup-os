import { useState } from "react";
import { useIssueAction } from "../api/queries";
import type { Issue } from "../api/types";
import { githubTaskTarget } from "./github-draft";

export const policies = ["manual", "any", "all"] as const;

export function useGithubPolicy(orgId: string, issue: Issue) {
  const change = useIssueAction(orgId);
  const [open, toggle] = useState(false);
  const [url, setUrl] = useState("");
  const pull = githubTaskTarget(url.trim())?.field.pullRequestUrl;
  const link = () => {
    if (!pull || change.isPending) return;
    change.mutate({ type: "update", id: issue.id, patch: { pullRequestUrl: pull } }, { onSuccess: () => setUrl("") });
  };
  const choose = (value: string) => {
    const mergePolicy = policies.find((policy) => policy === value);
    if (mergePolicy && !change.isPending) change.mutate({ type: "update", id: issue.id, patch: { mergePolicy } });
  };
  return {
    open,
    show: () => toggle(!open),
    url,
    setUrl,
    valid: !!pull,
    link,
    choose,
    busy: change.isPending,
    failed: change.isError,
    current: issue.mergePolicy ?? "any",
  };
}
