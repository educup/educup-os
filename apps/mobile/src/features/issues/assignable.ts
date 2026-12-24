import type { Actor, Agent, Member, OrgRole } from "@agenteschat/client";
import { nameOrder } from "@agenteschat/client/lib/order";
import { matchesWords } from "@agenteschat/ui/search";
import { sameActor } from "./pick";

/** Who sees a task besides administrators, as the task or its shared board says it; left out: everyone. */
export interface TaskReaders {
  mode: "everyone" | "people";
  userIds: readonly string[];
  roleIds?: readonly string[];
}

type Person = Pick<Member, "userId" | "name" | "email" | "handle" | "role"> & { roleIds?: string[] };
type Offered = Pick<Agent, "id" | "name" | "role" | "canTalk" | "scope">;

/**
 * Whether a person may be given a task: they must see it (mirror of `personSees`, packages/engine/src/issues.ts), as
 * the ones it is for or as an administrator. Where they work doesn't matter: an outside collaborator is a member too.
 */
export function mayHaveTask(
  person: Pick<Person, "userId" | "role" | "roleIds">,
  readers: TaskReaders | undefined,
  roles: readonly Pick<OrgRole, "id" | "kind" | "permissions">[],
): boolean {
  if (!readers || readers.mode === "everyone" || readers.userIds.includes(person.userId)) return true;
  const holds = (id: string) => person.roleIds?.includes(id) === true;
  return (
    person.role === "owner" ||
    readers.roleIds?.some(holds) === true ||
    roles.some((r) => r.permissions.includes("administrator") && (r.kind === "everyone" || holds(r.id)))
  );
}

export interface WhoRow {
  who: Actor;
  /** Empty for someone no longer in the workspace. */
  name: string;
  /** A person's email, an agent's role. */
  sub?: string;
}

/**
 * Who a task may be given to, in two sections: the people who see it, me first and the others by name, then the agents
 * I can talk to that work for the workspace (a person's own agent takes none). Whoever has it already (`had`) stays
 * listed in theirs though no longer offered, to take off or put back. `query` keeps the ones it finds by name, email,
 * handle or role.
 */
export function whoOffered({
  members,
  agents,
  had,
  meId,
  sees,
  nameOf,
  query = "",
  locale,
}: {
  members: Iterable<Person>;
  agents: readonly Offered[];
  had: readonly Actor[];
  meId: string | null;
  sees: (person: Person) => boolean;
  nameOf: (who: Actor) => string;
  query?: string;
  locale?: string;
}): { people: WhoRow[]; agents: WhoRow[] } {
  const byName = nameOrder(locale);
  const all = [...members];
  const handles = new Map(all.map((m) => [m.userId, m.handle]));
  const people: WhoRow[] = all
    .filter(sees)
    .sort((a, b) => Number(b.userId === meId) - Number(a.userId === meId) || byName(a.name, b.name))
    .map((m) => ({ who: { type: "person", id: m.userId }, name: m.name, sub: m.email }));
  const own: WhoRow[] = agents
    .filter((a) => a.canTalk !== false && a.scope !== "personal")
    .map((a) => ({ who: { type: "agent", id: a.id }, name: a.name, sub: a.role }));
  const kept = (type: Actor["type"], rows: WhoRow[]) => [
    ...rows,
    ...had
      .filter((who) => who.type === type && !rows.some((r) => sameActor(r.who, who)))
      .map((who) => ({ who, name: nameOf(who) })),
  ];
  const found = (r: WhoRow) =>
    !query.trim() || matchesWords(`${r.name} ${r.sub ?? ""} ${handles.get(r.who.id) ?? ""}`, query);
  return { people: kept("person", people).filter(found), agents: kept("agent", own).filter(found) };
}
