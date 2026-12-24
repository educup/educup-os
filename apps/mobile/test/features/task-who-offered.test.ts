import { describe, expect, test } from "bun:test";
import type { Actor } from "@agenteschat/client";
import { mayHaveTask, type TaskReaders, type WhoRow, whoOffered } from "../../src/features/issues/assignable";

type Input = Parameters<typeof whoOffered>[0];
const person = (id: string, name: string, over: object = {}) => ({
  userId: id,
  name,
  email: `${id}@example.com`,
  handle: id,
  role: "member" as const,
  roleIds: [] as string[],
  ...over,
});
const members = [
  person("zoe", "Zoé"),
  person("boss", "Olga", { role: "owner" }),
  person("me", "Mia"),
  person("lead", "Lia", { roleIds: ["admins"] }),
  // From outside the workspace, a member all the same.
  person("guest", "Bruno", { outsideOf: "Example Studio" }),
];
const agents = [
  { id: "ada", name: "Ada", role: "Research", canTalk: true, scope: "workspace" },
  { id: "shut", name: "Otto", role: "Finance", canTalk: false, scope: "workspace" },
  { id: "mine", name: "Pip", role: "Helper", canTalk: true, scope: "personal" },
] as Input["agents"];
const roles = [
  { id: "admins", kind: "custom" as const, permissions: ["administrator"] },
  { id: "design", kind: "custom" as const, permissions: ["post"] },
  { id: "all", kind: "everyone" as const, permissions: ["post"] },
];

const offered = (readers?: TaskReaders, over: Partial<Input> = {}) => {
  const { people, agents: bots } = whoOffered({
    members,
    agents,
    had: [],
    meId: "me",
    sees: (p) => mayHaveTask(p, readers, roles),
    nameOf: (who) => (who.id === "shut" ? "Otto" : ""),
    locale: "en",
    ...over,
  });
  const ids = (rows: WhoRow[]) => rows.map((r) => r.who.id);
  return { people: ids(people), agents: ids(bots) };
};

describe("who a task can be given to", () => {
  test("everyone in the workspace, outside collaborators too: me first, the others by name; agents apart", () => {
    const all = { people: ["me", "guest", "lead", "boss", "zoe"], agents: ["ada"] };
    expect(offered()).toEqual(all);
    expect(offered({ mode: "everyone", userIds: [] })).toEqual(all);
  });

  test("a limited task only goes to who sees it: the ones it names, owners and administrators", () => {
    expect(offered({ mode: "people", userIds: ["me", "zoe"] }).people).toEqual(["me", "lead", "boss", "zoe"]);
    // Not me when it isn't mine to see, as an administrator may take themselves off a list.
    expect(offered({ mode: "people", userIds: [] }).people).toEqual(["lead", "boss"]);
  });

  test("a board shared from GitHub also names roles", () => {
    const designer = person("dee", "Dee", { roleIds: ["design"] });
    const board: TaskReaders = { mode: "people", userIds: [], roleIds: ["design"] };
    expect(mayHaveTask(designer, board, roles)).toBe(true);
    expect(mayHaveTask(designer, { mode: "people", userIds: [] }, roles)).toBe(false);
  });

  test("while the roles load only owners pass as administrators", () => {
    const limited: TaskReaders = { mode: "people", userIds: [] };
    expect(members.filter((m) => mayHaveTask(m, limited, [])).map((m) => m.userId)).toEqual(["boss"]);
  });

  test("never an agent I can't talk to, nor a person's own agent", () => {
    expect(offered().agents).toEqual(["ada"]);
  });

  test("whoever has it stays listed once, in their section, though no longer offered", () => {
    const had: Actor[] = [
      { type: "person", id: "left" },
      { type: "person", id: "zoe" },
      { type: "agent", id: "shut" },
    ];
    expect(offered(undefined, { had })).toEqual({
      people: ["me", "guest", "lead", "boss", "zoe", "left"],
      agents: ["ada", "shut"],
    });
  });

  test("the search finds by name without accents, email and role", () => {
    expect(offered(undefined, { query: "zoe" })).toEqual({ people: ["zoe"], agents: [] });
    expect(offered(undefined, { query: "guest@example" })).toEqual({ people: ["guest"], agents: [] });
    expect(offered(undefined, { query: "research" })).toEqual({ people: [], agents: ["ada"] });
    expect(offered(undefined, { query: "nobody here" })).toEqual({ people: [], agents: [] });
  });
});
