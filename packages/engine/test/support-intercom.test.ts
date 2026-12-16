import { expect, test } from "bun:test";
import { intercomReader } from "../src/support-intercom";

test("retain all states, encode opaque cursors and reject incomplete paging data", async () => {
  const rows = ["open", "snoozed", "closed", "pending"].map((state, i) => ({
    id: String(i),
    title: null,
    team_assignee_id: null,
    state,
    updated_at: 1000,
    source: { body: "unprojected" },
  }));
  const read = intercomReader(async (path, headers) => {
    expect(path).toBe("/conversations?per_page=100&starting_after=a%2Bb%26c");
    expect(headers["Intercom-Version"]).toBe("2.18");
    return { conversations: rows, pages: { next: { starting_after: "opaque" } } };
  });
  const page = await read("a+b&c");
  expect(page.next).toBe("opaque");
  expect(page.items.map((i) => i.state)).toEqual(rows.map((i) => i.state));
  expect(page.items[0]).toEqual({
    queueId: "unassigned",
    externalId: "0",
    state: "open",
    updatedAt: new Date(1000000),
    title: "",
  });
  await expect(intercomReader(async () => ({ conversations: rows, pages: { next: {} } }))(null)).rejects.toThrow(
    "Invalid Intercom",
  );
});
