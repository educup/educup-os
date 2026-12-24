import { describe, expect, test } from "bun:test";
import type { Agent, Channel, Message, OrgSummary } from "../src";
import { localMeta, privateReplyTo, repliesInChannel, replyOf } from "../src/lib/reply";

/** Where a message can be answered outside its conversation (ADR 0334), the same on the web and the phone. */
const org = { id: "o", role: "member", permissions: ["post", "talk_to_agents", "dm_agents"] } as unknown as OrgSummary;
const agent = (more: Partial<Agent> = {}) => ({ id: "ada", name: "Ada", canTalk: true, ...more }) as Agent;
const message = (author: Message["author"], more: Partial<Message> = {}) =>
  ({ id: "m", channelId: "eng", threadId: null, author, body: "oi", createdAt: "", ...more }) as Message;
const bia = { type: "person", id: "bia" } as const;
const ada = { type: "agent", id: "ada" } as const;

describe("privateReplyTo", () => {
  const to = (m: Message, more: Partial<Parameters<typeof privateReplyTo>[1]> = {}) =>
    privateReplyTo(m, {
      org,
      meId: "me",
      agentOf: (id) => (id === "ada" ? agent() : undefined),
      isMember: (id) => id === "bia" || id === "me",
      dms: [{ channelId: "dm-bia", with: { type: "person", id: "bia", name: "Bia", handle: null } }],
      ...more,
    });

  test("to the person or the agent that wrote it", () => {
    expect(to(message(bia))).toEqual({ userId: "bia" });
    expect(to(message(bia, { threadId: "t" }))).toEqual({ userId: "bia" });
    expect(to(message(ada))).toEqual({ agentId: "ada" });
  });

  test("not mine, an app's, of who left, nor in our own DM", () => {
    expect(to(message({ type: "person", id: "me" }))).toBeNull();
    expect(to(message({ type: "app", id: "app" }))).toBeNull();
    expect(to(message({ type: "person", id: "gone" }))).toBeNull();
    expect(to(message({ type: "agent", id: "gone" }))).toBeNull();
    expect(to(message(bia, { channelId: "dm-bia" }))).toBeNull();
    // Another agent's words in my DM with Bia aren't Bia's.
    expect(to(message(ada, { channelId: "dm-bia" }))).toEqual({ agentId: "ada" });
  });

  test("not one unsent, deleted or confidential, nor where I can't write", () => {
    for (const more of [{ local: "pending" }, { deletedAt: "now" }, { meta: { confidential: true } }])
      expect(to(message(bia, more as Partial<Message>))).toBeNull();
    expect(to(message(bia), { org: { ...org, permissions: [] } })).toBeNull();
    expect(to(message(bia), { org: { ...org, deletion: {} } as OrgSummary })).toBeNull();
    expect(to(message(ada), { org: { ...org, permissions: ["post"] } })).toBeNull();
    expect(to(message(ada), { agentOf: () => agent({ canTalk: false }) })).toBeNull();
    // Even one I manage: its DM opens, and it wouldn't answer there.
    expect(to(message(ada), { agentOf: () => agent({ canTalk: false, canManage: true }) })).toBeNull();
  });
});

describe("repliesInChannel", () => {
  const eng = { isMember: true, can: { post: true, callAgents: true, manage: false } } as Channel;
  const may = (more: Partial<Parameters<typeof repliesInChannel>[2]> = {}, kind = "channel", m = message(bia)) =>
    repliesInChannel(m, { channelKind: kind as "channel" }, { org, channel: eng, ...more });

  test("a channel I write in, or a DM", () => {
    expect(may()).toBe(true);
    expect(may({ channel: undefined }, "dm")).toBe(true);
    expect(may({ channel: undefined, dmAgent: agent() }, "dm")).toBe(true);
  });

  test("nowhere a plain message can't go", () => {
    expect(may({ channel: undefined })).toBe(false);
    expect(may({ channel: { ...eng, isMember: false } })).toBe(false);
    expect(may({ channel: { ...eng, can: { post: false, callAgents: true, manage: false } } })).toBe(false);
    for (const layout of ["forum", "alerts"] as const) expect(may({ channel: { ...eng, layout } })).toBe(false);
    for (const kind of ["task", "file", "code"]) expect(may({}, kind)).toBe(false);
    expect(may({ channel: undefined, dmAgent: agent({ canTalk: false }) }, "dm")).toBe(false);
    expect(may({}, "channel", message(bia, { meta: { confidential: true } }))).toBe(false);
  });
});

test("a quote says where the original is only when it is elsewhere, before the server's copy and after", () => {
  const m = message(bia, { threadId: "t" });
  expect(replyOf(localMeta(m, "Bia", [], "dm-bia"))).toMatchObject({ messageId: "m", threadId: "t", channelId: "eng" });
  expect(replyOf(localMeta(m, "Bia", [], "eng"))).not.toHaveProperty("channelId");
  expect(replyOf(localMeta(m, "Bia", []))).not.toHaveProperty("channelId");
});
