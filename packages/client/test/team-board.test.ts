import { expect, test } from "bun:test";
import type { TeamBoardPlan } from "../src/api/team-board-types";
import type { Member } from "../src/api/types";
import {
  giveAccount,
  matchAccount,
  placeStatus,
  teamChoice,
  teamDraft,
  togglePerson,
  toggleRepository,
  toggleRole,
} from "../src/lib/team-board";

const plan: TeamBoardPlan = {
  remoteProject: "P",
  title: "Work",
  public: false,
  open: 2,
  repositories: [
    { id: "a", name: "acme/a", private: true },
    { id: "b", name: "acme/b", private: false },
  ],
  statuses: [
    { id: "s1", name: "Todo", columnId: "c1", stage: "todo" },
    { id: "s2", name: "Backlog", columnId: null, stage: "todo" },
  ],
  priorities: [{ id: "p1", name: "High", priority: "high" }],
  sprint: null,
  accounts: [
    { id: "U1", login: "ana", name: null, userId: "ana" },
    { id: "U2", login: "bia", name: null, userId: null },
  ],
};
const members = [{ userId: "ana" }, { userId: "bia", roleIds: ["dev"] }] as Member[];

test("the plan is ready but for who sees the tasks; the only private repository is where new ones go", () => {
  const draft = teamDraft(plan);
  expect(draft.defaultRepository).toBe("a");
  expect(teamChoice(plan, draft, members)).toBeNull();
  expect(teamChoice(plan, toggleRole(draft, "dev"), members)).toMatchObject({
    audience: { roleIds: ["dev"], userIds: [] },
    statuses: { s1: { columnId: "c1" }, s2: { stage: "todo" } },
    // Ana's account is known, but she isn't one of its people.
    people: {},
  });
  expect(teamChoice(plan, togglePerson(draft, "ana"), members)?.people).toEqual({ ana: "U1" });
  // A role nobody holds shares it with nobody.
  expect(teamChoice(plan, toggleRole(draft, "empty"), members)).toBeNull();
  expect(toggleRepository(draft, "a").defaultRepository).toBeNull();
});

test("a column holds one status and an account is one person's", () => {
  const moved = placeStatus(teamDraft(plan), "s2", "c1");
  expect(moved.statuses).toEqual({ s1: null, s2: "c1" });
  const matched = matchAccount(teamDraft(plan), "bia", "U1");
  expect(matched.people).toEqual({ bia: "U1" });
  expect(matchAccount(matched, "bia", "U1").people).toEqual({});
  expect(giveAccount({ ana: "U1", bia: "U2" }, "bia", "U1")).toEqual({ bia: "U1" });
  expect(giveAccount({ ana: "U1", bia: "U2" }, "bia", null)).toEqual({ ana: "U1" });
});
