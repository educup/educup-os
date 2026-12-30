import { expect, test } from "bun:test";
import { schema } from "@agenteschat/db";
import { readDetail, resources } from "../src/support-desk/detail";
import { reviewOperation } from "../src/support-desk/operations";
import { currentCase, facets, searchQueue } from "../src/support-desk/queue";
import { supportFixture } from "./support-desk.fixture";

test("current channel, tag names, typed attribute sorting, customer and private text stay scoped across page refreshes", async () => {
  const { deps, actor, second, policy, remote, activate, sync, webhook, f, close } = await supportFixture();
  try {
    const [first, hidden, third, last] = remote.conversations;
    if (!first || !third || !hidden || !last) throw Error("fixture");
    Object.assign(first, {
      channel: { initial: "messenger", current: "email" },
      custom_attributes: { rank: 23, active: false },
      conversation_rating: { rating: 2 },
      waiting_since: Math.floor(Date.now() / 1000) - 4000,
      tags: {
        tags: [
          { id: "t1", name: "Needs assistance" },
          { id: "t2", name: "Billing" },
        ],
      },
    });
    Object.assign(hidden, { custom_attributes: { hidden: "private" }, tags: { tags: [{ id: "s", name: "Secret" }] } });
    Object.assign(third, { custom_attributes: { rank: 3 } });
    Object.assign(last, { custom_attributes: { rank: 3 } });
    const person = policy.settings.mappings[1];
    if (!person || !remote.tickets[0]) throw Error("fixture");
    person.grants = person.grants.filter((g) => g !== "note" && g !== "contacts");
    Object.assign(remote.tickets[0], {
      ticket_parts: { ticket_parts: [{ id: "8", part_type: "comment", body: "Ticket confirmation" }] },
      ticket_attributes: { _default_description_: "Long receipt", reference: "ACME-241" },
    });
    await activate();
    await sync();
    await sync();
    const rows = (input: object) => searchQueue(deps, actor, { state: "all", ...input });
    expect((await rows({ channel: "email", tag: "needs assistance" })).items.map((r) => r.externalId)).toEqual(["101"]);
    expect((await rows({ tags: ["t1", "blue"], matchTags: "all" })).items).toHaveLength(0);
    expect((await rows({ tags: ["t1", "t2"], matchTags: "all" })).items).toHaveLength(1);
    expect((await rows({ customerRating: "negative", waitingFor: "hour" })).items.map((v) => v.externalId)).toEqual([
      "101",
    ]);
    expect((await rows({ customerRating: "negative", waitingFor: "day" })).items).toHaveLength(0);
    expect((await rows({ customerRating: "none" })).items.every((r) => r.externalId !== "101")).toBe(true);
    await expect(rows({ waitingFor: "past" })).rejects.toThrow();
    const options = await facets(deps, actor, false);
    expect(options.tags.map(({ name }) => name)).toEqual(["Billing", "Blue", "Needs assistance"]);
    expect(options.attributes).toEqual(["active", "rank"]);
    await expect(rows({ after: "2026-09-11T00:00:00Z", before: "2026-09-10T23:59:59Z" })).rejects.toThrow();
    const compound = { conditions: [{ field: "active", equals: "false" }], field: "rank", equals: "23", limit: 1 };
    expect((await rows(compound)).items.map((v) => v.externalId)).toEqual(["101"]);
    expect((await rows({ ...compound, equals: "3" })).items).toHaveLength(0);
    await expect(rows({ ...compound, conditions: [{ field: "__proto__" }] })).rejects.toThrow();

    const ordered = { orderByField: "rank", ascending: true, limit: 1, columns: ["rank"] };
    const low = await rows(ordered);
    expect(low.items[0]).toMatchObject({ externalId: "103", fields: { rank: 3 } });
    const equal = await rows({ ...ordered, cursor: low.next });
    expect(equal.items[0]?.externalId).toBe("104");
    expect((await rows({ ...ordered, cursor: equal.next })).items[0]?.externalId).toBe("101");
    expect((await rows({ field: "rank", equals: "23" })).items).toHaveLength(1);
    const target = { ...actor, externalId: "101", version: 1 };
    expect((await readDetail(deps, target, 1)).details).toMatchObject({ originChannel: "messenger", channel: "email" });
    expect(
      (
        await reviewOperation(deps, actor, {
          ...targetOf(target),
          id: crypto.randomUUID(),
          action: { kind: "reply", body: "Hi" },
        })
      ).channel,
    ).toBe("email");
    for (const query of ["ticket confirmation", "ACME-241", "long receipt"])
      expect((await rows({ view: "tickets", query })).items).toHaveLength(1);
    remote.parts.push(
      { id: "1", part_type: "comment", body: "Unique later message", tags: [{ id: "m1", name: "Message label" }] },
      { id: "2", part_type: "note", body: "Internal note only" },
      { id: "6", part_type: "internal_comment", body: "Only for staff" },
      { id: "7", part_type: "ticket_note", body: "Silent staff note" },
      { id: "3", part_type: "comment", body: "Former text", redacted: true },
    );
    await webhook("101");
    await sync();
    expect((await rows({ query: "Message label", in: "messages" })).items).toHaveLength(1);
    expect((await rows({ query: "unique later", in: "messages" })).items).toHaveLength(1);
    expect((await rows({ query: "internal note", in: "notes" })).items).toHaveLength(1);
    expect((await searchQueue(deps, second, { query: "internal note" })).items).toHaveLength(0);
    expect((await searchQueue(deps, second, { query: "internal note", in: "notes" })).items).toHaveLength(0);
    for (const query of ["Only for staff", "Silent staff note"]) {
      expect((await rows({ query, in: "messages" })).items).toHaveLength(0);
      expect((await rows({ query, in: "notes" })).items).toHaveLength(1);
      expect((await searchQueue(deps, second, { query })).items).toHaveLength(0);
    }
    const lower = await readDetail(deps, { ...second, ...(await currentCase(deps, second, "101")) }, 1);
    expect(lower.parts.some((p) => p.body.includes("staff"))).toBe(false);
    expect((await rows({ query: "Former text" })).items).toHaveLength(0);
    if (!remote.parts[0]) throw Error("fixture");
    remote.parts[0].redacted = true;
    await webhook("101");
    await sync();
    expect((await rows({ query: "unique later" })).items).toHaveLength(0);
    expect(JSON.stringify(await f.db.select().from(schema.supportSearchPages))).not.toContain("unique later");
  } finally {
    await close();
  }
});

function targetOf({ externalId, version }: { externalId: string; version: number }) {
  return { externalId, version };
}

test("macros use cursor pages, inbox visibility, plain authorized substitutions and reject unresolved variables", async () => {
  const { deps, actor, remote, activate, sync, close } = await supportFixture();
  try {
    const urls: string[] = [];
    deps.http = (async (r: URL | Request | string, init: RequestInit) => {
      const u = new URL(r instanceof Request ? r.url : r);
      if (u.pathname !== "/macros") return remote.http(r, init);
      urls.push(u.search);
      if (!u.searchParams.has("starting_after"))
        return Response.json({
          data: [{ id: "h", name: "Later", visible_to: "specific_teams", visible_to_team_ids: ["2"] }],
          pages: { next: { starting_after: "a+/=" } },
        });
      return Response.json({
        data: [
          {
            id: "m",
            name: "Later greeting",
            visible_to: "everyone",
            body_text: 'Hi {{user.first_name}}, {{user.email}}. {{user.phone|fallback:"ask"}}. {{unknown}}',
          },
          { id: "f", name: "Later", visible_to: "everyone", available_on: ["messenger"], body_text: "no" },
          { id: "z", name: "Other", visible_to: "everyone", body_text: "unrelated" },
        ],
      });
    }) as typeof fetch;
    await activate();
    await sync();
    const item = { externalId: "101", version: 1 };
    const result = await resources(deps, { ...actor, ...item }, "macros", "later");
    expect(result.value).toEqual([
      { id: "m", name: "Later greeting", body: "Hi Customer, case@example.com. ask. {{unknown}}", available: [] },
    ]);
    expect(urls[1]).toContain("starting_after=a%2B%2F%3D");
    await expect(
      reviewOperation(deps, actor, {
        ...item,
        id: crypto.randomUUID(),
        action: { kind: "reply", body: "Hi {{unknown}}" },
      }),
    ).rejects.toThrow();
    expect(remote.writes).toHaveLength(0);
  } finally {
    await close();
  }
});

test("point reads index all pages and forget them as soon as their record is deleted", async () => {
  const { sync, activate, actor, deps, remote, webhook, close, f } = await supportFixture();
  try {
    remote.options.details = true;
    await activate();
    await sync();
    await webhook("101");
    // A continuation may follow another receipt. Stop as soon as the tail is searchable.
    for (let i = 0; i < 15; i++) {
      await sync();
      if (
        (await f.db.select({ page: schema.supportSearchPages.page }).from(schema.supportSearchPages)).some(
          (p) => p.page === 6,
        )
      )
        break;
    }
    const rows = await searchQueue(deps, actor, { query: "part 556", in: "messages" });
    expect(rows.items.map((i) => i.externalId)).toEqual(["101"]);
    expect((await searchQueue(deps, actor, { query: "part 1\npart 2", in: "messages" })).items).toHaveLength(0);
    remote.options.unknown = true;
    await webhook("101");
    await sync();
    const pages = await f.db.select().from(schema.supportSearchPages);
    expect(pages.filter((r) => r.externalId === "101" && r.kind === "conversation")).toHaveLength(0);
    expect((await searchQueue(deps, actor, { query: "part 556" })).items).toHaveLength(0);
  } finally {
    await close();
  }
});
