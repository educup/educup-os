import { type GitHubRef, githubRef } from "@agenteschat/live/github";
import type { GitHubHttp } from "./github-app";

export interface ReaderScope {
  orgId: string;
  connection: string;
  viewer: string;
  grantVersion: string;
}
function endpoint({ kind, resource: r, url }: GitHubRef) {
  switch (kind) {
    case "repository":
      return "";
    case "issue":
      return `/issues/${r}`;
    case "pull":
      return `/pulls/${r}`;
    case "discussion":
    case "file":
      return null;
    case "release":
      return `/releases/tags/${encodeURIComponent(decodeURIComponent(r))}`;
    case "compare":
      return `/compare/${encodeURIComponent(decodeURIComponent(r))}`;
    case "commit":
      return `/commits/${r}`;
    case "run":
      return r.includes("/") ? `/actions/jobs/${r.split("/").pop()}` : `/actions/runs/${r}`;
    case "comment": {
      const pull = /^\/[^/]+\/[^/]+\/pull\/([1-9]\d*)$/.exec(new URL(url).pathname);
      if (pull && r.startsWith("pullrequestreview-"))
        return `/pulls/${pull[1]}/reviews/${r.slice("pullrequestreview-".length)}`;
      return r.startsWith("issuecomment-")
        ? `/issues/comments/${r.slice(13)}`
        : r.startsWith("discussion_r")
          ? `/pulls/comments/${r.slice(12)}`
          : null;
    }
  }
}
const clean = (v: unknown) => (typeof v === "string" ? v.replace(/\p{Cc}/gu, " ").slice(0, 180) : "");
type GitHubCard = {
  url: string;
  title: string;
  siteName: string;
  description: string | null;
  image: null;
  icon: null;
};
type Flight = { key: string; stale: boolean; orgId: string; result: Promise<GitHubCard | null> };
const flights = new WeakMap<object, Set<Flight>>();

// Only overlap identical reads. Never keep settled content, credentials or an unbounded
// invalidation history. A webhook fences old results before clients are asked to refetch.
export function invalidateGitHubReads(owner: object, orgId: string) {
  for (const flight of flights.get(owner) ?? []) if (flight.orgId === orgId) flight.stale = true;
}

export function sharedGitHubRead(owner: object, orgId: string, key: string, load: () => Promise<GitHubCard | null>) {
  const pending = flights.get(owner) ?? new Set<Flight>();
  for (const flight of pending) if (!flight.stale && flight.key === key && flight.orgId === orgId) return flight.result;
  if (pending.size >= 8) return Promise.resolve(null);
  flights.set(owner, pending);
  const flight: Flight = {
    orgId,
    key,
    stale: false,
    result: Promise.resolve()
      .then(load)
      .then((card) => (flight.stale ? null : card))
      .catch(() => null)
      .finally(() => pending.delete(flight)),
  };
  pending.add(flight);
  return flight.result;
}

export function publicGitHubReads(http: GitHubHttp, readerToken?: string, owner: object = {}) {
  let resume = 0;
  async function request(ref: GitHubRef, path: string, graphql?: string) {
    if (resume > Date.now()) return null;
    const response = await http.fetch(
      graphql ? `${http.apiUrl}/graphql` : `${http.apiUrl}/repos/${ref.repository}${path}`,
      {
        ...(graphql ? { method: "POST", body: graphql } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        headers: {
          ...(graphql ? { "Content-Type": "application/json" } : {}),
          ...(readerToken ? { authorization: `Bearer ${readerToken}` } : {}),
          Accept: "application/vnd.github+json",
          "User-Agent": "agenteschat",
        },
      },
    );
    if (response.status === 429 || response.headers.get("x-ratelimit-remaining") === "0")
      resume = Date.now() + 1000 * Math.max(60, Number(response.headers.get("retry-after")) || 0);
    if (!response.ok || Number(response.headers.get("content-length")) > 524288) return null;
    const reader = response.body?.getReader();
    if (!reader) return null;
    const bytes = new Uint8Array(524288);
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (size + value.length > bytes.length) {
        await reader.cancel();
        return null;
      }
      bytes.set(value, size);
      size += value.length;
    }
    return JSON.parse(new TextDecoder().decode(bytes.subarray(0, size)));
  }
  // Bound both pages and bytes. Keep the aggregate ahead of long branch names and check labels.
  async function pullSignals(ref: GitHubRef, path: string, sha: string) {
    const counts = { failed: 0, pending: 0, passed: 0, skipped: 0 };
    const failures: string[] = [];
    const decisions = new Map<number, string>();
    const contexts = new Set<string>();
    let incomplete = false;
    let combinedFailure = false;
    const record = (name: string, state: string) => {
      if (state === "success") counts.passed++;
      else if (state === "skipped" || state === "neutral") counts.skipped++;
      else if (
        ["failure", "error", "cancelled", "timed_out", "action_required", "startup_failure", "stale"].includes(state)
      ) {
        counts.failed++;
        if (failures.length < 3) failures.push([name.slice(0, 48), state].join(" "));
      } else counts.pending++;
    };
    for (const source of ["check-runs", "status", "reviews"] as const) {
      for (let page = 1; page <= 3; page++) {
        const route = source === "reviews" ? path + "/reviews" : "/commits/" + sha + "/" + source;
        const response = await request(ref, route + "?per_page=50&page=" + page).catch(() => null);
        const rows = source === "reviews" ? response : source === "status" ? response?.statuses : response?.check_runs;
        if (!Array.isArray(rows) || (source === "status" && response.sha !== sha)) {
          incomplete = true;
          break;
        }
        if (source === "status" && ["failure", "error"].includes(response.state)) combinedFailure = true;
        for (const row of rows) {
          if (!row) {
            incomplete = true;
            continue;
          }
          if (source === "reviews") {
            if (row.commit_id !== sha || !row.user?.id || row.state === "COMMENTED") continue;
            decisions.set(row.user.id, clean(row.state));
          } else if (source === "status") {
            if (!row.context || contexts.has(row.context)) continue;
            contexts.add(row.context);
            record(clean(row.context), clean(row.state));
          } else if (row.head_sha === sha) record(clean(row.name), clean(row.conclusion ?? row.status));
        }
        const total = source === "reviews" ? undefined : response.total_count;
        if (typeof total === "number" ? (page - 1) * 50 + rows.length >= total : rows.length < 50) break;
        if (page === 3 || rows.length < 50) {
          incomplete = true;
          break;
        }
      }
    }
    const reviews = [...decisions.values()];
    const changes = reviews.filter((d) => d === "CHANGES_REQUESTED").length;
    const approved = reviews.filter((d) => d === "APPROVED").length;
    return [
      sha.slice(0, 7),
      incomplete ? "⚠ …" : "",
      combinedFailure && !counts.failed ? "CI ×" : "",
      counts.failed ? "CI × " + counts.failed : "",
      changes ? "CHANGES_REQUESTED " + changes : "",
      counts.pending ? "CI … " + counts.pending : "",
      counts.passed && !incomplete && !combinedFailure ? "CI ✓ " + counts.passed : "",
      counts.skipped ? "CI − " + counts.skipped : "",
      approved && !incomplete ? "APPROVED " + approved : "",
      ...failures,
    ];
  }
  async function read(ref: GitHubRef): Promise<GitHubCard | null> {
    if (ref.kind === "discussion") {
      // GitHub Discussions requires an authenticated GraphQL read. Public readers can use Open Graph instead.
      if (!readerToken) return null;
      const [owner, name] = ref.repository.split("/");
      const graph = await request(
        ref,
        "",
        JSON.stringify({
          query: `query Discussion($owner:String!,$name:String!,$number:Int!){
      repository(owner:$owner,name:$name){discussion(number:$number){title category{name} answerChosenAt comments{totalCount} answer{bodyText}}}}`,
          variables: { owner, name, number: Number(ref.resource) },
        }),
      );
      const discussion = graph?.data?.repository?.discussion;
      if (graph?.errors?.length || !discussion?.title) return null;
      return {
        url: ref.url,
        title: clean(discussion.title),
        siteName: `GitHub · ${ref.repository}`,
        description: [
          clean(discussion.category?.name),
          discussion.answerChosenAt ? "answered" : "",
          String(discussion.comments?.totalCount ?? ""),
          clean(discussion.answer?.bodyText),
        ]
          .filter(Boolean)
          .join(" · "),
        image: null,
        icon: null,
      };
    }
    if (ref.kind === "file") {
      // Prefer the longest matching branch. Never include file contents or a signed download URL.
      const parts = ref.resource.split("/").map(decodeURIComponent);
      if (parts.some((x) => !x || x === "." || x === ".." || /[/\\\p{Cc}]/u.test(x))) return null;
      for (let split = Math.min(parts.length - 1, 5); split >= 1; split--) {
        const revision = parts.slice(0, split).join("/");
        const path = parts.slice(split);
        const data = await request(
          ref,
          `/contents/${path.map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(revision)}`,
        );
        if (!data) continue;
        if (data.type !== "file" || data.path !== path.join("/") || data.submodule_git_url) return null;
        const hash = new URL(ref.url).hash;
        return {
          url: ref.url,
          title: clean(data.path),
          siteName: `GitHub · ${ref.repository}`,
          description: clean(revision) + (/^#L\d+(-L\d+)?$/.test(hash) ? ` · ${clean(hash)}` : ""),
          image: null,
          icon: null,
        };
      }
      return null;
    }
    const path = endpoint(ref);
    if (path === null) return null;
    const data = await request(ref, path);
    if (!data) return null;
    if (!readerToken && (data.private || data.visibility === "private")) return null;
    if (ref.kind === "comment" && (!data.html_url || githubRef(data.html_url)?.key !== ref.key)) return null;
    if (ref.kind === "issue" && data.pull_request) return read({ ...ref, kind: "pull" });
    if (ref.kind === "run" && ref.resource.includes("/") && String(data.run_id) !== ref.resource.split("/")[0])
      return null;
    const title = clean(
      data.title ??
        data.display_title ??
        data.name ??
        data.commit?.message ??
        data.tag_name ??
        data.body ??
        (ref.kind === "compare" ? decodeURIComponent(ref.resource) : (data.status ?? data.state)),
    );
    if (!title) return null;
    const state = data.merged ? "merged" : data.draft ? "draft" : clean(data.conclusion ?? data.state ?? data.status);
    const details: string[] = [];
    const count = (value: unknown, label: string) => {
      if (typeof value === "number" && Number.isFinite(value)) details.push(`${label} ${value}`);
    };
    switch (ref.kind) {
      case "compare":
        count(data.total_commits, "commits");
        count(data.ahead_by, "↑");
        count(data.behind_by, "↓");
        if (Array.isArray(data.files)) count(data.files.length, data.files.length >= 300 ? "files ≥" : "files");
        break;
      case "release":
        details.push(clean(data.published_at), clean(data.body));
        break;
      case "issue": {
        for (const label of (Array.isArray(data.labels) ? data.labels : []).slice(0, 5))
          details.push(clean(label.name));
        for (const person of (Array.isArray(data.assignees) ? data.assignees : []).slice(0, 5))
          if (person.login) details.push(`@${clean(person.login)}`);
        details.push(clean(data.milestone?.title));
        count(data.comments, "💬");
        break;
      }
      case "run": {
        count(data.run_number, "#");
        details.push(clean(data.head_branch), clean(data.head_sha).slice(0, 7), clean(data.event));
        const start = Date.parse(data.started_at ?? data.run_started_at);
        const end = Date.parse(data.completed_at ?? (data.status === "completed" ? data.updated_at : ""));
        if (end >= start) details.push(Math.round((end - start) / 1000) + " s");
        break;
      }
      case "pull":
        details.push(clean(data.base?.ref));
        count(data.changed_files, "files");
        count(data.additions, "+");
        count(data.deletions, "−");
        break;
      case "repository":
        details.push(clean(data.visibility), clean(data.language));
        count(data.stargazers_count, "★");
        count(data.forks_count, "⑂");
        break;
      case "commit":
        details.push(clean(data.sha).slice(0, 7), clean(data.commit?.author?.name), clean(data.commit?.author?.date));
        if (Array.isArray(data.files)) count(data.files.length, data.files.length >= 300 ? "files ≥" : "files");
        count(data.stats?.additions, "+");
        count(data.stats?.deletions, "−");
        break;
      case "comment":
        details.push(clean(data.path));
        break;
    }
    const sha = clean(data.head?.sha);
    if (ref.kind === "pull" && /^[a-f0-9]{40}$/.test(sha)) {
      details.unshift(...(await pullSignals(ref, path, sha)));
    }
    return {
      url: ref.url,
      title,
      siteName: `GitHub · ${ref.repository}`,
      description:
        [
          state,
          ...(ref.kind === "pull" ? details : []),
          clean(data.user?.login ?? data.author?.login),
          clean(data.description),
          clean(data.head?.ref),
          ...(ref.kind === "pull" ? [] : details),
        ]
          .filter(Boolean)
          .join(" · ")
          .slice(0, 600) || null,
      image: null,
      icon: null,
    };
  }
  return (scope: ReaderScope, url: string, discussion?: () => Promise<GitHubCard | null>) => {
    const ref = githubRef(url);
    if (!ref || resume > Date.now()) return Promise.resolve(null);
    const key = JSON.stringify([
      scope.orgId,
      scope.connection,
      scope.viewer,
      scope.grantVersion,
      "github",
      ref.kind,
      url,
    ]);
    return sharedGitHubRead(owner, scope.orgId, key, () =>
      ref.kind === "discussion" && !readerToken && discussion ? discussion() : read(ref),
    );
  };
}
