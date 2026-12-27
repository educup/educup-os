import { expect, test } from "bun:test";
import { intercomConversation, intercomReader } from "../src/support-intercom";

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
    assigneeId: null,
    waitingSince: null,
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

test("authoritative reads bind the conversation, page through parts and omit redacted bodies", async () => {
  const read = intercomConversation(async (path, headers) => {
    expect(path).toBe("/conversations/42?display_as=plaintext&page=1&per_page=100");
    expect(headers["Intercom-Version"]).toBe("2.18");
    return {
      id: "42",
      title: "Fixture",
      state: "open",
      team_assignee_id: 3,
      updated_at: 2,
      conversation_parts: {
        conversation_parts: [
          { id: "1", part_type: "note", created_at: 1, body: "Internal" },
          { id: "2", part_type: "comment", created_at: 2, body: "Removed", redacted: true },
        ],
        pages: { next: { page: 2 } },
      },
    };
  });
  const result = await read("42");
  expect(result.summary.queueId).toBe("team:3");
  expect(result.parts.map((p) => [p.type, p.body])).toEqual([
    ["note", "Internal"],
    ["comment", null],
  ]);
  expect(result.next).toBe(2);
  await expect(read("../")).rejects.toThrow("Invalid Intercom");
  await expect(
    intercomConversation(async () => ({
      id: "41",
      state: "open",
      team_assignee_id: null,
      updated_at: 1,
      conversation_parts: { conversation_parts: [], pages: {} },
    }))("42"),
  ).rejects.toThrow("Invalid Intercom");
});
