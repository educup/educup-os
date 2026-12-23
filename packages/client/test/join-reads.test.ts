import { expect, test } from "bun:test";
import { createHttpApi } from "../src/index";

const ORG = "/api/app/organizations/o1";
type Part = { status: number; body: unknown };

/** An app's client on a server whose boot answers `parts`, and what it asked. */
function app(parts: Record<string, Part> | number, baseUrl = "") {
  const asked: string[] = [];
  const api = createHttpApi({
    baseUrl,
    join: true,
    fetch: async (input) => {
      const url = new URL(input, "https://app.example.com");
      const path = decodeURIComponent(input.slice(baseUrl.length));
      asked.push(path);
      if (!url.pathname.endsWith("/boot")) return Response.json({ members: ["own"], pins: ["own"], messages: [] });
      if (typeof parts === "number") return Response.json({ error: { code: "x", message: "x" } }, { status: parts });
      const names = url.searchParams.get("parts")?.split(",") ?? [];
      return Response.json({ parts: Object.fromEntries(names.flatMap((n) => (parts[n] ? [[n, parts[n]]] : []))) });
    },
  });
  return { api, asked };
}
const members = { status: 200, body: { members: ["boot"] } };
const pins = { status: 200, body: { pins: ["boot"] } };
const read = ({ api }: ReturnType<typeof app>, channel = "c1") =>
  Promise.all([api.chat.members("o1", channel), api.pins?.list("o1", channel)]) as Promise<unknown>;

test("a conversation's reads of one moment go in one request, each answered as its own route would", async () => {
  for (const base of ["", "https://chat.example.com"]) {
    const a = app({ channelMembers: members, pins }, base);
    expect(await read(a)).toEqual([["boot"], ["boot"]]);
    expect(a.asked).toEqual([`${ORG}/boot?channelId=c1&parts=channelMembers,pins`]);
  }
});

test("another conversation's go in theirs, the messages wait for nobody, and a read alone keeps its route", async () => {
  const a = app({ channelMembers: members, pins });
  await Promise.all([read(a, "c1"), read(a, "c2"), a.api.chat.messages("o1", "c1", { limit: 100, onCards: () => {} })]);
  expect(a.asked.sort()).toEqual([
    `${ORG}/boot?channelId=c1&parts=channelMembers,pins`,
    `${ORG}/boot?channelId=c2&parts=channelMembers,pins`,
    `${ORG}/channels/c1/messages?limit=100&include=cards`,
  ]);
  a.asked.length = 0;
  expect(await a.api.chat.members("o1", "c1")).toEqual(["own"] as never);
  expect(a.asked).toEqual([`${ORG}/channels/c1/members`]);
});

test("a part refused is that route's refusal; one that broke, or an older server doesn't know, asks its own route", async () => {
  const refused = app({
    channelMembers: { status: 403, body: { error: { code: "forbidden", message: "no" } } },
    pins,
  });
  await expect(read(refused)).rejects.toMatchObject({ status: 403, code: "forbidden" });
  expect(refused.asked).toHaveLength(1);

  const broken = app({ channelMembers: { status: 500, body: null }, pins });
  expect(await read(broken)).toEqual([["own"], ["boot"]]);
  expect(broken.asked).toEqual([`${ORG}/boot?channelId=c1&parts=channelMembers,pins`, `${ORG}/channels/c1/members`]);

  const older = app({ channelMembers: members });
  expect(await read(older)).toEqual([["boot"], ["own"]]);
  older.asked.length = 0;
  await read(older);
  // Known now not to know pins: nothing is asked twice, and what is left alone goes by its route.
  expect(older.asked.sort()).toEqual([`${ORG}/channels/c1/members`, `${ORG}/channels/c1/pins`]);
});

test("a server without the boot is asked route by route, and not tried again for each conversation", async () => {
  const a = app(404);
  expect(await read(a)).toEqual([["own"], ["own"]]);
  a.asked.length = 0;
  await read(a, "c2");
  expect(a.asked.sort()).toEqual([`${ORG}/channels/c2/members`, `${ORG}/channels/c2/pins`]);
});

test("a request that only reads leaves the answers on their way alone; a write lets go of them", async () => {
  let dropped = 0;
  const api = createHttpApi({
    early: { take: () => undefined, drop: () => void dropped++ },
    fetch: async () => Response.json({ conversations: [], message: {} }),
  });
  await api.chat.deletedMessages?.("o1", [{ channelId: "c1", ids: ["m1"] }]);
  expect(dropped).toBe(0);
  await api.dms.markRead("o1", "c1");
  expect(dropped).toBe(1);
});
