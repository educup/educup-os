import type { ApiClient } from "@agenteschat/client";

type Ask = { segments: readonly string[]; method: string; query: Record<string, unknown>; body: unknown };
/** `over` answers before the made-up library does: a promise that never comes, an error, or other data. */
export function fakeConfiguration(agentId: string, over?: (ask: Ask) => unknown) {
  const calls: { segments: readonly string[]; method: string; body: unknown }[] = [];
  const source = {
    id: "31c1c737-6b56-48cc-b9ae-b81d670bb09a",
    name: "Editorial",
    scope: "personal",
    kind: "push",
    revision: 2,
    enabled: true,
    disconnectedAt: null,
    policy: { sharing: "private", trustedChannels: [] },
    credential: null,
    lastSyncAt: "2026-12-22T01:45:00Z",
  };
  const item = {
    resourceId: "a3796ae7-cc42-48a7-980e-d6461345cf68",
    name: "career-planning",
    kind: "skill",
    id: "careers",
    version: 2,
    requirements: { execution: "any", requires: {} },
    state: "active",
    description: "Career advice.",
  };
  const before = {
    spec: { id: item.id, kind: item.kind },
    files: [{ path: "SKILL.md", content: "Start with a question." }],
  };
  let preferences: unknown = { inherit: [], overrides: {} };
  const configuration: ApiClient["configuration"] = async (_org, segments, o) => {
    const method = o?.method ?? "GET";
    calls.push({ segments, method, body: o?.json });
    const own = over?.({ segments, method, query: o?.query ?? {}, body: o?.json });
    if (own !== undefined) return (await own) as never;
    const [id, action, more] = segments;
    function response() {
      if (!id) return { sources: [source], available: true, canManageWorkspace: true };
      if (!action)
        return {
          ...source,
          counts: { skill: 1, instructions: 0, "mcp-server": 0 },
          pending: [
            { id: "weekly", reviewRequired: true, conflicts: 0, approved: false, expiresAt: "2028-03-01T10:00:00Z" },
          ],
        };
      if (action === "credentials") return { token: "one-time-example" };
      if (action === "agents") {
        if (!more) return { items: [{ id: agentId, name: "Ada", handle: "ada", external: false }] };
        if (method === "PUT") preferences = (o?.json as { preferences: unknown } | undefined)?.preferences;
        return {
          external: false,
          machine: null,
          preferences,
          revision: 2,
          resources: [{ ...item, mode: "disabled", availability: "disabled", endpoints: [] }],
        };
      }
      if (action === "resources") return more ? { ...item, ...before } : { items: [item], nextCursor: null };
      if (action === "plans") {
        if (o?.query?.resource)
          return { before, after: { ...before, files: [{ path: "SKILL.md", content: "Start with an example." }] } };
        const ref = { kind: item.kind, id: item.id };
        return {
          planId: "weekly",
          baseRevision: 2,
          manifestDigest: "sha256:" + "d".repeat(64),
          revision: "weekly",
          conflicts: [],
          missingBlobs: [],
          creates: [],
          updates: [ref],
          unchanged: [],
          retirements: [],
          requiredApprovals: [ref],
          approved: false,
          expiresAt: "2028-03-01T10:00:00Z",
        };
      }
      if (action === "history")
        return {
          items: [
            {
              revision: 1,
              label: "first",
              createdAt: source.lastSyncAt,
              summary: { creates: 1, updates: 0, retirements: 0 },
            },
          ],
          nextCursor: null,
        };
      if (action === "disconnect") return { revision: 2, agents: [agentId], resources: 1 };
      return {};
    }
    return response() as never;
  };
  return { calls, configuration };
}
