import { afterEach, expect, test } from "bun:test";
import { mounted, setupDom } from "@agenteschat/ui/testing";

setupDom();

import type { Message } from "@agenteschat/client";
import { cleanup } from "@testing-library/react";
import { ADA_ID, createFakeApi, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

afterEach(() => cleanup());

const said = (id: string, author: Message["author"], minute: number): Message => ({
  id,
  channelId: GENERAL_ID,
  threadId: null,
  author,
  body: `Mensagem ${id}`,
  mentionedAgentIds: [],
  agentRunId: null,
  createdAt: new Date(Date.UTC(2026, 9, 1, 8, minute)).toISOString(),
});

/** What each row may mount at most, as it is today: lower one when a row gets lighter, never raise it. */
const MOST = { person: 33, agent: 45 };
/** The same for the elements it stands in: WebKit shows and hides a conversation at a cost for each one. */
// 2026-12-24: an agent's went from 20 to 21 for the place its work's line takes on its name's line (`WorkPlace`).
const MOST_ELEMENTS = { person: 22, agent: 21 };

test("a message nobody has touched mounts none of what its cards, menus and tips open, and no more than it does today", async () => {
  const state = seedState();
  state.messages = [
    said("person", { type: "person", id: "u-walter" }, 0),
    said("agent", { type: "agent", id: ADA_ID }, 1),
  ];
  await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
  await settle(8);
  for (const [id, most] of Object.entries(MOST) as [keyof typeof MOST, number][]) {
    const row = document.querySelector(`[data-message-id="${id}"]`) as HTMLElement;
    const names = mounted(row);
    // It is the row, whole: its author's card can open from its face and its name.
    expect(names.filter((name) => name === "ProfileTrigger")).toHaveLength(2);
    // Radix's own around a closed card or menu (its triggers, anchors, portals), and the kit's layers.
    expect(
      names.filter((name) => /^(Popper|Presence$|Primitive|Portal|DropdownMenu|Popover.+)|Layer$/.test(name)),
    ).toEqual([]);
    expect({ id, mounted: names.length }).toEqual({ id, mounted: Math.min(names.length, most) });
    const elements = row.querySelectorAll("*").length + 1;
    expect({ id, elements }).toEqual({ id, elements: Math.min(elements, MOST_ELEMENTS[id]) });
  }
});
