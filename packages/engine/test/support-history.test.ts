import { expect, test } from "bun:test";
import { schema } from "@agenteschat/db";
import { deskRights, operatorRights } from "@agenteschat/ui/support-access";
import { archive, caseHandling, exportHistory, sideThreads } from "../src/support-desk/history";
import { supportFixture } from "./support-desk.fixture";

async function setup() {
  const f = await supportFixture();
  const [lead, person] = f.policy.settings.mappings;
  if (!lead || !person) throw Error();
  Object.assign(lead, { deskRole: "supervisor", rights: deskRights });
  Object.assign(person, {
    deskRole: "operator",
    rights: operatorRights,
    grants: person.grants.filter((v) => v !== "bulk"),
  });
  await f.activate();
  await f.sync();
  await f.sync();
  return {
    ...f,
    me: { ...f.actor, externalId: "101", version: 1 },
    other: { ...f.second, externalId: "101", version: 1 },
  };
}
test("exports all six pages in the selected zone, omit private data, audit the download and enforce the current profile", async () => {
  const { deps, remote, me, other, close } = await setup();
  try {
    const request = { format: "text", zone: "America/Mexico_City", locale: "es" };
    const calls = remote.calls.length;
    await expect(exportHistory(deps, other, request)).rejects.toThrow();
    await expect(exportHistory(deps, me, { ...request, zone: "not/a/zone" })).rejects.toThrow();
    expect(remote.calls).toHaveLength(calls);
    remote.options.details = true;
    const txt = await exportHistory(deps, me, request);
    const body = Buffer.from(txt.data, "base64").toString();
    expect(body).toContain("Part 556");
    expect(body).toContain("[Eliminado]");
    expect(body).toContain("America/Mexico_City");
    expect(txt.partial).toBe(false);
    expect(remote.calls.slice(calls).filter((v) => v === "/conversations/101")).toHaveLength(6);
    remote.options.details = false;
    remote.parts.push(
      { id: "101", part_type: "note", body: "private note" },
      { id: "102", part_type: "comment", body: "removed", redacted: true },
      {
        id: "103",
        part_type: "comment",
        body: "*Never parse this* <script>",
        attachments: [{ name: "notes.pdf", url: "https://example.org/private/" }],
      },
    );
    const printable = Buffer.from((await exportHistory(deps, me, request)).data, "base64").toString();
    expect(printable).not.toContain("private");
    expect(printable).not.toContain("removed");
    expect(printable).toContain("*Never parse this* <script>");
    expect(printable).toContain("notes.pdf");
    const pdf = await exportHistory(deps, me, { ...request, format: "pdf" });
    expect(Buffer.from(pdf.data, "base64").subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.name).toBe("support-101.pdf");
  } finally {
    await close();
  }
});
test("older cases are read live, filtered by queue and never copied into the workspace", async () => {
  const { me, remote, deps, close, f } = await setup();
  try {
    const [one, two] = remote.conversations;
    if (!one || !two) throw Error();
    const old = Math.floor(Date.now() / 1000) - 120 * 86400;
    Object.assign(one, { updated_at: old, id: "811" });
    Object.assign(two, { updated_at: old, id: "812" });
    const find = await archive(deps, me, { operation: "find", kind: "conversation", term: "order" });
    if (!("items" in find)) throw Error("missing list");
    expect(find.items?.map((v) => v.externalId)).toEqual(["811"]);
    const load = { operation: "history", externalId: "811", page: 1, updated: old };
    const detail = await archive(deps, me, load);
    expect(detail.parts?.[0]?.body).toContain("order");
    await expect(archive(deps, me, { ...load, externalId: "812" })).rejects.toThrow();
    await expect(archive(deps, me, { ...load, updated: old - 3 })).rejects.toThrow();
    expect((await f.db.select().from(schema.supportConversations)).some((v) => v.externalId === "811")).toBe(false);
  } finally {
    await close();
  }
});
test("archive criteria match all opening words and apply date, conversation and ticket filters without leaking across queues", async () => {
  const { me, deps, remote, policy, activate, close } = await setup();
  try {
    const original = deps.http;
    if (!original) throw Error();
    const searches: { query: { operator: string; value: unknown[] }; pagination: { starting_after?: string } }[] = [];
    deps.http = (async (url, init) => {
      if (String(url).includes("/search")) searches.push(JSON.parse(String(init?.body)));
      return original(url, init);
    }) as typeof fetch;
    const from = "2025-04-03T00:00:00.000Z",
      until = "2025-04-05T23:59:59.999Z";
    const t = Date.parse(from) / 1000;
    const [first, second] = remote.conversations;
    if (!first || !second) throw Error();
    Object.assign(first, { updated_at: t, id: "801", open: true });
    Object.assign(second, { updated_at: t, id: "802", open: true });
    const find = {
      operation: "find",
      kind: "conversation",
      term: "school   refund",
      priority: "high",
      channel: "email",
      email: "case@example.com",
      open: true,
      from,
      until,
      after: "p2",
    };
    const result = await archive(deps, me, find);
    expect(result.items?.map((i) => i.externalId)).toEqual(["801"]);
    expect(searches[0]?.pagination.starting_after).toBe("p2");
    expect(searches[0]?.query.value).toEqual([
      { field: "updated_at", operator: "<", value: Date.parse(until.slice(0, 10) + "T00:00:00Z") / 1000 + 86400 },
      { field: "updated_at", operator: ">", value: t - 1 },
      { field: "open", operator: "=", value: true },
      { field: "source.author.email", operator: "=", value: "case@example.com" },
      { field: "source.type", operator: "=", value: "email" },
      { field: "priority", operator: "=", value: "high" },
      ...["school", "refund"].map((value) => ({
        operator: "OR",
        value: [
          { field: "source.subject", operator: "~", value },
          { field: "source.body", operator: "=", value },
        ],
      })),
    ]);
    const base = { operation: "find", kind: "ticket" };
    await archive(deps, me, { ...base, category: "task", open: false });
    expect(searches[1]?.query.value).toContainEqual({ field: "category", operator: "=", value: "task" });
    expect(searches[1]?.query.value).toContainEqual({ field: "open", operator: "=", value: false });
    await archive(deps, me, { ...base, term: "793" });
    expect(searches[2]?.query.value).toContainEqual({ field: "id", operator: "=", value: "793" });
    for (const invalid of [
      base,
      { ...base, channel: "email" },
      { ...find, until: "2025-04-01T00:00:00.000Z" },
      { ...find, term: "1 2 3 4 5 6 7 8 9" },
    ])
      await expect(archive(deps, me, invalid)).rejects.toThrow();
    expect(searches).toHaveLength(3);
    policy.settings.fields = policy.settings.fields.filter((v) => v !== "email");
    await activate();
    const n = searches.length;
    await expect(archive(deps, me, find)).rejects.toThrow();
    expect(searches).toHaveLength(n);
  } finally {
    await close();
  }
});
test("active time is only visible to supervisors for their own teams and closed intervals cannot have negative duration", async () => {
  const { deps, me, other, close } = await setup();
  try {
    const original = deps.http;
    if (!original) throw Error();
    let state = "ok",
      reads = 0;
    const start = "2026-01-09T09:00:00Z",
      end = "2026-01-09T09:03:08Z";
    deps.http = (async (url, init) => {
      if (!String(url).endsWith("/conversations/101/team_handling_segments")) return original(url, init);
      reads++;
      if (state === "unavailable") return new Response(null, { status: 403 });
      return Response.json({
        team_handling_segments: [
          { team: { id: "1", name: "not a label" }, started_at: start, ended_at: end },
          { team: { id: "2" }, started_at: start, ended_at: end },
          { team: null, started_at: start, ended_at: end },
          { team: { id: 1 }, started_at: "2026-01-09T12:45:00+03:00", ended_at: state === "ok" ? null : start },
        ],
      });
    }) as typeof fetch;
    await expect(caseHandling(deps, other)).rejects.toThrow();
    expect(reads).toBe(0);
    expect(await caseHandling(deps, me)).toEqual({
      available: true,
      periods: [
        { team: "team:1", start: Date.parse("2026-01-09T09:45:00Z"), end: null },
        { team: "team:1", start: Date.parse(start), end: Date.parse(end) },
      ],
    });
    state = "changed";
    await expect(caseHandling(deps, me)).rejects.toThrow();
    state = "unavailable";
    expect(await caseHandling(deps, me)).toEqual({ available: false, periods: [] });
  } finally {
    await close();
  }
});
test("side threads stay separate from public message history", async () => {
  const { deps, me, close } = await setup();
  try {
    const original = deps.http;
    if (!original) throw Error();
    deps.http = (async (url, init) => {
      if (String(url).includes("/side_conversations"))
        return Response.json({
          side_conversations: [
            {
              side_conversation_id: "950",
              conversation_parts: [{ id: "33", part_type: "comment", body: "private message" }],
            },
          ],
        });
      return original(url, init);
    }) as typeof fetch;
    const result = await sideThreads(deps, me, 1);
    expect(result.threads[0]?.parts[0]?.body).toBe("private message");
    deps.http = (async (url, init) =>
      String(url).includes("/side_conversations")
        ? new Response(null, { status: 403 })
        : original(url, init)) as typeof fetch;
    expect((await sideThreads(deps, me, 1)).available).toBe(false);
  } finally {
    await close();
  }
});
