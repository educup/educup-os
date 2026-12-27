import { useQuery } from "@tanstack/react-query";
import { allowed, type Client, type Draft, type Page, type RecordApp } from "./studio-data";
export type Node = { path: string; hash: string; bytes: number };
export type Tree = Page<Node> & { total: number };
export type FilePage = { path: string; size: number; hash: string; content: string; next: number | null };
export type Matches = {
  matches: { path: string; line: number; column: number; snippet: string }[];
  next: number | null;
};
export type Checkpoint = {
  sha: string;
  parent: string | null;
  draftId: string | null;
  message: string;
  author: string;
  createdAt: string;
  gitSha?: string;
};
export type CommitHistory = Page<Checkpoint>;
export type Change = { path: string; before: string | null; after: string | null };
export type Comparison = Page<Change> & {
  total: number;
  path?: string;
  before?: FilePage | null;
  after?: FilePage | null;
};
export type Detail = Draft & {
  main: string;
  sharedWith: string[];
  project: { stack: string; migrations: string[]; warnings: string[]; environment: string[]; lockfiles: string[] };
  changes: number;
};
export type Candidate = {
  draftId: string;
  base: string;
  currentMain: string;
  head: string;
  candidate: string;
  changed: string[];
  changedCount: number;
  conflicts: string[];
  manifestChanged: boolean;
  independentReview: boolean;
  status: "ready" | "conflict" | "external";
  digest?: string;
  approved?: boolean;
  artifact?: string;
  migrations?: string[];
  review?: string[];
  code?: string;
};
export function writable(app: RecordApp, d?: Draft) {
  return !!d?.editable && d.state === "active" && allowed(app, "edit");
}
export function useFile(c: Client, appId: string, revision: string, path?: string) {
  return useQuery({
    queryKey: ["studio", c.orgId, c.userId, "full-file", appId, revision, path],
    enabled: !!path,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: true,
    queryFn: ({ signal }) => readAll(c, appId, revision, path ?? "", signal),
  });
}
export async function readAll(
  c: Pick<Client, "call">,
  appId: string,
  revision: string,
  path: string,
  signal?: AbortSignal,
) {
  let content = "",
    offset = 0,
    sha = "";
  for (let n = 0; n < 15; n++) {
    const data: FilePage = await c.call<FilePage>("read", { appId, revision, path, offset }, signal);
    if (data.path !== path || data.size > 524288 || (n > 0 && data.hash !== sha)) throw Error("revision");
    content += data.content;
    sha = data.hash;
    if (data.next === null) {
      if (content.length !== data.size) throw Error("length");
      return { ...data, content };
    }
    if (data.next <= offset || data.next !== content.length) throw Error("offset");
    offset = data.next;
  }
  throw Error("file size");
}
export function nextPanel(result: { state: string }) {
  return result.state === "accepted" ? ("versions" as const) : ("changes" as const);
}
export function fileChange(before: string | null, after: string | null) {
  if (!before) return "added" as const;
  if (!after) return "deleted" as const;
  return "modified" as const;
}
