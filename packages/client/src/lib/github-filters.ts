import { githubRef } from "@agenteschat/live/github";
import type { Issue } from "../api/types";

type State = NonNullable<Issue["githubSync"]>["state"];
export function githubStateKey(state: State) {
  return state === "conflict" || state === "error" || state === "pending"
    ? (`common.githubSync_${state}` as const)
    : (`githubApp.state_${state}` as const);
}
export function githubFilters(
  rows: Issue[],
  selected: string,
  text: (key: ReturnType<typeof githubStateKey> | "common.githubFilter" | "common.githubPrFilter") => string,
) {
  const repos = new Set<string>();
  let connected = false;
  for (const row of rows) {
    if (row.githubSync) connected = true;
    const issue = row.githubUrl && githubRef(row.githubUrl);
    if (issue) repos.add(issue.repository);
    for (const pr of row.pullRequests) {
      const target = githubRef(pr.url);
      if (target) repos.add(target.repository);
    }
  }
  if (!selected && !connected && !repos.size) return [];
  if (selected.startsWith("repo:")) repos.add(selected.slice(5));
  return [
    { value: "provider:github", label: text("common.githubFilter") },
    { value: "has:pr", label: text("common.githubPrFilter") },
    ...(connected || selected.startsWith("sync:")
      ? (["active", "completed", "paused", "disconnected", "conflict", "pending", "error"] as const).map((s) => ({
          value: `sync:${s}`,
          label: text(githubStateKey(s)),
        }))
      : []),
    ...[...repos].sort().map((repo) => ({ value: `repo:${repo}`, label: repo })),
  ];
}
