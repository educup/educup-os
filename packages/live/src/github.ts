export type GitHubKind =
  | "issue"
  | "pull"
  | "repository"
  | "commit"
  | "run"
  | "release"
  | "discussion"
  | "comment"
  | "file"
  | "compare";
export interface GitHubRef {
  kind: GitHubKind;
  repository: string;
  resource: string;
  url: string;
  key: string;
}

export function githubRef(url: string): GitHubRef | null {
  if (url.length > 2048 || !/^https:\/\/github\.com\//i.test(url) || /[\\\s]/.test(url)) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const [, owner, name, ...parts] = u.pathname.replace(/\/$/, "").split("/");
  if (!owner || !name || !/^[-\w]+$/.test(owner) || !/^[-.\w]+$/.test(name)) return null;
  const repository = owner.toLowerCase() + "/" + name.toLowerCase();
  const path = parts.join("/");
  const anchor = u.hash;
  const make = (kind: GitHubKind, resource: string): GitHubRef => ({
    kind,
    repository,
    resource,
    url,
    key: JSON.stringify([repository, path, anchor]),
  });
  if (!path) return make("repository", "");
  const item = /^(issues|pull|discussions)\/([1-9]\d*)$/.exec(path);
  if (item) {
    if (item[1] !== "discussions" && /^#(issuecomment-|discussion_r|pullrequestreview-)\d+$/.test(anchor))
      return make("comment", anchor.slice(1));
    return make(item[1] === "pull" ? "pull" : item[1] === "issues" ? "issue" : "discussion", item[2] ?? "");
  }
  if (/^commit\/[a-f\d]{7,40}$/i.test(path)) return make("commit", path.slice(7));
  if (/^actions\/runs\/\d+(\/job\/\d+)?$/.test(path)) return make("run", path.slice(13));
  if (/^releases\/tag\/.+/.test(path)) return make("release", path.slice(13));
  if (/^blob\/.+\/.+/.test(path)) return make("file", path.slice(5));
  if (/^compare\/.+\.\.\..+/.test(path)) return make("compare", path.slice(8));
  return null;
}

// Private Project values are scoped to a foreground reader. Never persist in Tasks or the offline queue.
export type PrivatePage = { installation: string; number: number; remoteProject: string; cursor?: string };
export type PrivateTarget = PrivatePage & { issueId: string; url: string };
export type PrivateDetails = {
  issueId: string;
  itemId: string;
  repositoryId: string;
  repository: string;
  url: string;
  title: string;
  body: string;
  updatedAt: string;
  editable: boolean;
  labels: { id: string; name: string }[];
  availableLabels: { id: string; name: string }[];
  assignees: { id: string; login: string }[];
  assignableUsers: { id: string; login: string }[];
  fields: {
    id: string;
    name: string;
    type: "SINGLE_SELECT" | "DATE" | "TEXT" | "NUMBER";
    options: { id: string; name: string }[];
    value: string | number | null;
  }[];
  comments: { id: string; author: string | null; body: string; createdAt: string; url: string }[];
  hasOlderComments: boolean;
};
export type PrivateChange =
  | { kind: "body"; before: string; value: string }
  | { kind: "labels" | "assignees"; before: string[]; value: string[] }
  | { kind: "field"; fieldId: string; before: string | number | null; value: string | number | null }
  | { kind: "comment"; value: string };
export type PrivateWrite = { confirm: true; operationId: string } & (
  | (PrivateTarget & { change: PrivateChange })
  | (PrivatePage & {
      change: { kind: "create"; repositoryId: string; repository: string; title: string; body: string };
    })
);

export type ProjectScope = {
  kind: "active" | "current" | "future" | "since" | "all" | "custom";
  since?: string;
  states?: string[];
  sprints?: string[];
  labels?: string[];
};
export type ProjectCounts = { total: number; included: number; excluded: number; past: number };
