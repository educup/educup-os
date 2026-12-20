import type { ProjectScope } from "@agenteschat/live/github";

export interface ScopeIssue {
  id: string;
  state?: string;
  createdAt?: string;
  status?: string;
  labels?: string[];
  sprints: { title: string; startDate: string; duration: number }[];
}
function dates(issue: ScopeIssue) {
  return issue.sprints.map((s) => {
    const start = Date.parse(s.startDate);
    if (!Number.isFinite(start) || !(s.duration > 0)) throw Error("project.incomplete");
    return { start, end: start + s.duration * 86400000, key: JSON.stringify([s.startDate, s.title]) };
  });
}
export function matchesScope(issue: ScopeIssue, scope: ProjectScope, now: number) {
  const has = (filter: string[] | undefined, values: (string | undefined)[]) =>
    !filter?.length || values.some((v) => v && filter.some((f) => v.toLowerCase() === f.toLowerCase()));
  switch (scope.kind) {
    case "active":
      return issue.state === "OPEN";
    case "all":
      return true;
    case "current":
      return dates(issue).some((d) => d.start <= now && now < d.end);
    case "future":
      return dates(issue).some((d) => now < d.end);
    case "since":
      return !!scope.since && !!issue.createdAt && Date.parse(issue.createdAt) >= Date.parse(scope.since);
    case "custom":
      return (
        has(scope.states, [issue.state, issue.status]) &&
        has(
          scope.sprints,
          issue.sprints.map((s) => s.title),
        ) &&
        has(scope.labels, issue.labels ?? [])
      );
  }
}

export async function scanProject<T>(
  read: (cursor?: string) => Promise<{ items: T[]; next?: string }>,
  consume: (item: T, cursor?: string) => void,
) {
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    for (const item of page.items) consume(item, cursor);
    cursor = page.next;
    if (cursor) {
      if (seen.has(cursor)) throw Error("project.cursor");
      seen.add(cursor);
    }
  } while (cursor);
}

export function scopeCounter(scope: ProjectScope, now = Date.now()) {
  const ids = new Set<string>(),
    past = new Set<string>(),
    kept = new Set<string>();
  let included = 0;
  return {
    add(issue: ScopeIssue, linked = false) {
      if (ids.has(issue.id)) return;
      ids.add(issue.id);
      const selected = linked || matchesScope(issue, scope, now);
      if (selected) included++;
      for (const d of dates(issue)) {
        if (d.end > now) continue;
        if (selected) {
          kept.add(d.key);
          past.delete(d.key);
        } else if (!kept.has(d.key)) past.add(d.key);
      }
    },
    result: () => ({ total: ids.size, included, excluded: ids.size - included, past: past.size }),
  };
}
