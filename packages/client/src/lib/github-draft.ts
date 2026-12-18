import { githubRef } from "@agenteschat/live/github";
import { useCallback, useMemo, useState } from "react";
import { previewLinks } from "./preview-links";

/** Drafts stay local. Only exact URLs already present in the final message may be suppressed. */
export function draftReferences(body: string) {
  return previewLinks(body, [], true).flatMap((url) => {
    const ref = githubRef(url);
    return ref ? [ref] : [];
  });
}

export function useGithubDraft(scope: string) {
  const [draft, set] = useState<{ scope: string; links: ReturnType<typeof draftReferences>; removed: string[] }>({
    scope,
    links: [],
    removed: [],
  });
  const update = useCallback(
    (text: string) => {
      const links = draftReferences(text);
      set((previous) => {
        if (
          previous.scope === scope &&
          previous.links.length === links.length &&
          links.every((link, i) => link.url === previous.links[i]?.url)
        )
          return previous;
        return {
          scope,
          links,
          removed:
            previous.scope === scope ? previous.removed.filter((url) => links.some((link) => link.url === url)) : [],
        };
      });
    },
    [scope],
  );
  const remove = useCallback(
    (url: string) => set((prev) => ({ ...prev, removed: [...new Set([...prev.removed, url])] })),
    [],
  );
  const visible = useMemo(
    () => (draft.scope === scope ? draft.links.filter((link) => !draft.removed.includes(link.url)).slice(0, 3) : []),
    [draft, scope],
  );
  function take(text: string) {
    const final = new Set(draftReferences(text).map((ref) => ref.url));
    const removed = draft.scope === scope ? draft.removed.filter((url) => final.has(url)) : [];
    update("");
    return removed.length ? { suppressedPreviews: removed } : {};
  }
  return { visible, update, remove, take };
}

/** Only forward the reference, never an access token, tracking query, or private preview fields. */
export function githubTaskTarget(href: string) {
  const ref = githubRef(href.split("#")[0] ?? "");
  if (!ref || (ref.kind !== "issue" && ref.kind !== "pull")) return null;
  return {
    field:
      ref.kind === "pull"
        ? { pullRequestUrl: `https://github.com/${ref.repository}/pull/${ref.resource}` }
        : { githubUrl: `https://github.com/${ref.repository}/issues/${ref.resource}` },
    title: ref.repository + "#" + ref.resource,
    url: "https://github.com/" + ref.repository + "/" + (ref.kind === "pull" ? "pull" : "issues") + "/" + ref.resource,
  };
}

export function cardLinks(all: string[], expanded: boolean) {
  const count = all.reduce((sum, url) => sum + Number(Boolean(githubRef(url))), 0);
  return { compact: count > 1, grouped: count > 3, links: expanded ? all : all.slice(0, all.length - count + 3) };
}

export type GithubPlace = Pick<import("../api/types").Message, "channelId" | "threadId" | "id"> & {
  link?: number;
  revision?: string;
};

export function githubPrompt(href: string, prompt: string) {
  const ref = githubRef(href);
  if (!ref) return "";
  const url = new URL(href);
  url.search = "";
  // OAuth fragments and arbitrary user text are never instructions for an agent.
  if (!/^#(?:(?:issuecomment-|discussion_r|pullrequestreview-)\d+|L\d+(?:-L\d+)?)$/.test(url.hash)) url.hash = "";
  return prompt + "\n" + url.href;
}

const githubStates = [
  "open",
  "draft",
  "closed",
  "merged",
  "success",
  "failure",
  "in_progress",
  "pending",
  "queued",
  "completed",
  "cancelled",
  "skipped",
  "changes_requested",
  "timed_out",
  "action_required",
  "neutral",
] as const;

export function githubSummary(href: string, description: string | null) {
  const ref = githubRef(href);
  if (!ref) return null;
  const [state, ...rest] = (description ?? "").split(" · ");
  const shown = ["issue", "pull", "run", "release"].includes(ref.kind)
    ? githubStates.find((s) => s === state?.toLowerCase())
    : undefined;
  const head = ref.kind === "pull" && /^[a-f0-9]{7}$/.test(rest[0] ?? "");
  const signal = head ? rest.slice(1, 8).find((value) => /^(CI ×|CHANGES_REQUESTED |CI … )/.test(value)) : null;
  const attention = signal?.startsWith("CI ×")
    ? "failure"
    : signal?.startsWith("CHANGES_REQUESTED")
      ? "changes_requested"
      : signal
        ? "pending"
        : null;
  return {
    attention,
    attentionKey: attention ? (`common.githubState_${attention}` as const) : null,
    kind: ref.kind,
    heading: githubTaskTarget(href)?.title ?? ref.repository,
    state: shown ?? "",
    stateKey: shown ? (`common.githubState_${shown}` as const) : null,
    details: shown ? rest.join(" · ") : description,
  };
}
