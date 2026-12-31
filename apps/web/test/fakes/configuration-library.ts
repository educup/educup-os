import { ApiError } from "@agenteschat/client";
import { fakeConfiguration } from "./configuration";

const day = (n: number) => `2026-06-${String(n).padStart(2, "0")}T10:00:00Z`;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FAR = "2099-03-01T10:00:00Z";
export const SOURCE = uuid(1);
const source = (n: number, name: string, more: object = {}) => ({
  id: uuid(n),
  name,
  scope: "personal",
  kind: "push",
  revision: 12,
  enabled: true,
  disconnectedAt: null,
  policy: { sharing: "private", trustedChannels: [] },
  credential: { expiresAt: FAR, scopes: ["read", "plan", "sync", "skills:sync"] },
  lastSyncAt: day(9),
  ...more,
});
const resource = (n: number, kind: string, name: string, more: object = {}) => ({
  resourceId: uuid(100 + n),
  id: name,
  name,
  kind,
  description: null,
  version: n,
  requirements: { platforms: ["linux", "macos"], cli: ["git"] },
  state: "active",
  ...more,
});
const LONG = "quarterly-planning-and-stakeholder-communication-for-distributed-teams-with-shared-calendars";
export const MANY_RESOURCES = Array.from({ length: 75 }, (_, i) =>
  resource(i + 1, i < 70 ? "skill" : "instructions", (i < 70 ? "task-" : "notes-") + (i + 1)),
);
export const RESOURCES = [
  resource(1, "skill", "code-review", { description: "Reviews a change for bugs, missing tests and unclear names." }),
  resource(2, "skill", LONG, {
    description:
      "Prepares the plan of a quarter from the team's notes, writes one page for each stakeholder and keeps the dates of every shared calendar in step with it.",
  }),
  resource(3, "instructions", "house-style", { description: "How this team writes." }),
  resource(4, "mcp-server", "issue-tracker"),
  resource(5, "skill", "old-release-notes", { state: "retired" }),
];
const REVIEW = {
  planId: "plan",
  manifestDigest: `sha256:${"4f".repeat(32)}`,
  revision: "2026-06-10-main",
  baseRevision: 12,
  missingBlobs: [] as string[],
  approved: false,
  expiresAt: FAR,
  creates: [{ kind: "skill", id: "incident-summary" }],
  updates: [
    { kind: "skill", id: "code-review" },
    { kind: "mcp-server", id: "issue-tracker" },
  ],
  retirements: [{ kind: "skill", id: "old-release-notes" }],
  unchanged: [{ kind: "instructions", id: "house-style" }],
  requiredApprovals: [
    { kind: "skill", id: "code-review", reason: "changed_content" },
    { kind: "mcp-server", id: "issue-tracker", reason: "connection" },
  ],
  conflicts: [] as object[],
};
const skillFile = (line: string) =>
  `---\nname: code-review\ndescription: Reviews a change.\n---\n\n# Code review\n\nRead the whole change first.\n${line}\nSay what is good too.\n`;

export type LibraryLook = {
  /** Other sources in the library, or none. */
  sources?: object[];
  /** What the open source says beside its defaults. */
  status?: object;
  review?: Partial<typeof REVIEW>;
  resources?: object[];
  /** Requests (`GET resources`, `PATCH`) that never answer, or fail. */
  hangs?: (key: string) => boolean;
  fails?: (key: string) => boolean;
  member?: boolean;
  binding?: object;
  /** Synced, and no agent was given anything yet. */
  noAccess?: boolean;
};

/** A library with something of everything, for the stories and the tests of its pages. */
export function configurationLibrary(agentId: string, look: LibraryLook = {}) {
  const main = source(1, "Product team skills", look.status);
  const sources = look.sources ?? [
    main,
    source(2, "Shared instructions and MCP servers for every support and operations agent in the company", {
      enabled: false,
    }),
    source(3, "Experiments", { kind: "copy", revision: 3, credential: null }),
    source(4, "New publisher", {
      revision: 0,
      lastSyncAt: null,
      credential: null,
      counts: { skill: 0, instructions: 0, "mcp-server": 0 },
    }),
    source(5, "Archive", { disconnectedAt: day(1), enabled: false }),
    source(6, "Company handbook", { scope: "workspace" }),
  ];
  const resources = (look.resources ?? RESOURCES) as typeof RESOURCES;
  const saved = new Map<string, unknown>();
  return fakeConfiguration(agentId, ({ segments, method, query, body }) => {
    const [id, part, more] = segments;
    const key = [method, ...segments.slice(1)].join(" ").trim();
    if (look.hangs?.(key)) return new Promise(() => {});
    if (look.fails?.(key)) throw new ApiError(503, "unavailable", "The server is not available.");
    if (method === "PUT" && part === "agents" && more) saved.set(more, (body as { preferences: unknown }).preferences);
    if (method !== "GET") return part === "credentials" && method === "POST" ? { token: "ecs_example-only" } : {};
    if (!id) return { sources, available: true, canManageWorkspace: !look.member };
    if (!part)
      return {
        counts: { skill: 24, instructions: 3, "mcp-server": 2 },
        ...(sources.find((s) => (s as { id: string }).id === id) ?? main),
        pending:
          id === SOURCE ? [{ id: "plan", approved: false, reviewRequired: true, conflicts: 0, expiresAt: FAR }] : [],
        ...(id === SOURCE ? look.status : {}),
      };
    if (part === "resources") {
      if (more) {
        const item = resources.find((r) => r.resourceId === more);
        return {
          ...item,
          spec: { id: item?.id, kind: item?.kind, digest: `sha256:${"4f".repeat(32)}` },
          files: [
            { path: "SKILL.md", content: skillFile("Look for bugs before style.") },
            { path: "references/checklist.md", content: "- tests\n- names\n- errors" },
            { path: "assets/diagram.png", bytes: 20480 },
          ],
        };
      }
      const q = String(query.q ?? "").toLowerCase();
      const state = query.state ?? "active";
      return {
        items: resources.filter(
          (r) => r.name.includes(q) && (!query.kind || r.kind === query.kind) && (state === "all" || r.state === state),
        ),
        nextCursor: null,
      };
    }
    if (part === "plans")
      return query.resource
        ? {
            before: {
              spec: { id: "code-review" },
              files: [{ path: "SKILL.md", content: skillFile("Look for bugs.") }],
            },
            after: {
              spec: { id: "code-review" },
              files: [{ path: "SKILL.md", content: skillFile("Look for bugs and missing tests.") }],
            },
          }
        : { ...REVIEW, ...look.review };
    if (part === "history")
      return {
        items: [12, 11, 10].map((revision) => ({
          revision,
          label: `2026-06-0${revision - 3}-main`,
          digest: "",
          summary: { creates: revision % 2, updates: 2, retirements: 0 },
          createdAt: day(revision - 3),
        })),
        nextCursor: null,
      };
    if (part === "disconnect") return { revision: 12, agents: [agentId], resources: 29 };
    if (part === "agents") {
      if (!more)
        return {
          items: [
            { id: agentId, name: "Ada", handle: "ada", external: false },
            { id: uuid(900), name: "Desk assistant", handle: "desk", external: true },
          ],
        };
      return {
        external: more === uuid(900),
        machine: { id: "machine", name: "Studio computer", online: true },
        preferences: {
          inherit: ["skill"],
          overrides: {
            [uuid(104)]: { mode: "ask", endpoint: "cloud" },
            [uuid(103)]: { mode: "disabled" },
          },
        },
        revision: 4,
        resources: resources
          .filter((r) => r.state === "active")
          .map((r, i) => ({
            ...r,
            mode: r.kind === "instructions" ? "disabled" : "allow",
            availability: ["available", "missing-dependency", "disabled", "authentication-required"][i % 4],
            endpoints:
              r.kind === "mcp-server"
                ? [
                    {
                      name: "cloud",
                      endpoint: {
                        transport: "streamable-http",
                        url: "https://issues.example.com/mcp",
                        authentication: { type: "bearer", reference: "issues-key" },
                      },
                      accounts: [{ id: "account", label: "Issues, team account" }],
                    },
                    {
                      name: "computer",
                      endpoint: { transport: "stdio", command: "issues-mcp", args: ["serve"], platforms: ["linux"] },
                      accounts: [],
                    },
                  ]
                : [],
          })),
        ...(look.noAccess || more === uuid(900) ? { preferences: { inherit: [], overrides: {} } } : {}),
        ...(saved.has(more) ? { preferences: saved.get(more) } : {}),
        ...look.binding,
      };
    }
    return undefined;
  });
}
