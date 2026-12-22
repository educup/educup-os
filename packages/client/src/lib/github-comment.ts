import { useState } from "react";

/**
 * `message.meta.githubComment` (ADR 0328, server-made): `in`, a comment written on GitHub; `out`, a message its author
 * sent there too, on its way or refused as `state` says. `url` is the comment's, once there is one.
 */
export interface GithubCommentMark {
  way: "in" | "out";
  url: string | null;
  login?: string;
  state?: "sending" | "failed";
}

export function githubCommentOf(meta: Record<string, unknown> | null | undefined): GithubCommentMark | null {
  const mark = meta?.githubComment;
  if (!mark || typeof mark !== "object") return null;
  const { way, url, login, state } = mark as Record<string, unknown>;
  if (way !== "in" && way !== "out") return null;
  return {
    way,
    url: typeof url === "string" && url.startsWith("https://") ? url : null,
    ...(typeof login === "string" ? { login } : {}),
    ...(state === "sending" || state === "failed" ? { state } : {}),
  };
}

/** What a post says of it, from its optimistic meta: it was sent with the repository on screen, public or not. */
export function postedGithubComment(meta: Record<string, unknown> | null | undefined) {
  const mark = meta?.githubComment as { way?: unknown; public?: unknown } | undefined;
  return mark?.way === "out" ? { github: { confirmPublic: mark.public === true } } : {};
}

/** The repository a message of a task's conversation can be a comment in (`ThreadInfo.github`). */
export type GithubCommentOffer = { repository: string; public: boolean };

/**
 * "Also on GitHub" beside a task's composer: off for each message until its author turns it on, so nothing said between
 * colleagues leaves by habit.
 */
export function useGithubComment(scope: string, offer: GithubCommentOffer | null | undefined) {
  const [chosen, choose] = useState<string | null>(null);
  const on = Boolean(offer) && chosen === scope;
  return {
    offer: offer ?? null,
    on,
    set: (value: boolean) => choose(value ? scope : null),
    /** The sent message's part of the meta. The next one is off again. */
    take: (): Record<string, unknown> => {
      if (!on || !offer) return {};
      choose(null);
      return { githubComment: { way: "out", url: null, state: "sending", public: offer.public } };
    },
  };
}
