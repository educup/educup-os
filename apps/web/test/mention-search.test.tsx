import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type Agent, type ChannelMember, keys, type Me, type Member } from "@agenteschat/client";
import type { ComposerSuggestion } from "@agenteschat/ui";
import { cleanup, render } from "@testing-library/react";
import { AppProviders } from "@/app/providers";
import { OrgProvider } from "@/components/org-context";
import { useMentionSearch } from "@/hooks/useMentionSearch";
import { createFakeApi, seedState } from "./fake-api";
import { makeServices, settle } from "./render";

/* Who an @ offers as it is typed, on a workspace of hundreds: the channel's first, then by what the letters start. */

afterEach(() => cleanup());

/** The search over `agents` and `people` (their names), the ones in `inside` being the channel's; everyone else's too. */
async function search(agents: string[], people: string[], inside?: string[], everyone = false) {
  const state = seedState();
  const agent = state.agents[0] as Agent;
  const person = state.members[0] as Member;
  const me = state.me as Me;
  const org = me.organizations[0] as Me["organizations"][number];
  const handleOf = (name: string, i: number) => `${name.slice(0, 3).toLowerCase()}${i}`;
  state.agents = agents.map((name, i) => ({ ...agent, id: name, name, handle: handleOf(name, i) }));
  state.members = people.map((name, i) => ({
    ...person,
    userId: name,
    name,
    handle: handleOf(name, i),
    email: "x@lima.dev",
  }));
  const members = inside?.map((id) => ({ type: agents.includes(id) ? "agent" : "person", id }) as ChannelMember);
  const services = makeServices(createFakeApi(state));
  services.queryClient.setQueryData(keys.agents(org.id), state.agents);
  services.queryClient.setQueryData(keys.members(org.id), state.members);
  const found: { of?: (q: string) => ComposerSuggestion[] } = {};
  function Probe() {
    found.of = useMentionSearch(members, "channel", everyone);
    return null;
  }
  render(
    <AppProviders services={services}>
      <OrgProvider me={me} org={org}>
        <Probe />
      </OrgProvider>
    </AppProviders>,
  );
  await settle(4);
  return (q: string) => (found.of as (q: string) => ComposerSuggestion[])(q);
}
const names = (rows: ComposerSuggestion[]) => rows.map((r) => r.label);

test("the channel's first, then who starts with the letters, then by name; accents and case don't matter", async () => {
  const of = await search(["Luna", "Alva"], ["Zoë Luz", "Luís Prado", "Ana Lujan", "Bruno"], ["Ana Lujan", "Luna"]);
  expect(names(of("LU"))).toEqual(["Luna", "Ana Lujan", "Luís Prado", "Zoë Luz"]);
  expect(names(of(""))).toEqual(["Ana Lujan", "Luna", "Alva", "Bruno", "Luís Prado", "Zoë Luz"]);
  expect(names(of("lima"))).toEqual(["Ana Lujan", "Bruno", "Luís Prado", "Zoë Luz"]);
  expect(of("nobody")).toEqual([]);
  // An agent outside the channel says so; a person doesn't.
  expect(of("alv")[0]).toMatchObject({ note: "não está no canal", group: "No workspace" });
  expect(of("bru")[0]?.note).toBeUndefined();
});

test("eight at most, whatever the workspace's size, and the word for everyone on top where it may be said", async () => {
  const many = Array.from({ length: 300 }, (_, i) => `Ana ${String(i).padStart(3, "0")}`);
  const of = await search([], many, many.slice(100), true);
  expect(names(of("ana"))).toEqual(many.slice(100, 108));
  expect(names(of("todos"))[0]).toBe("@todos");
});

test("with no channel to be in, one list with no groups", async () => {
  const of = await search(["Luna"], ["Ana"]);
  expect(of("").map(({ label, note, group }) => ({ label, note, group }))).toEqual([
    { label: "Ana", note: undefined, group: undefined },
    { label: "Luna", note: undefined, group: undefined },
  ]);
});
