import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import {
  useArtifacts,
  useChannelThreads,
  useExchangeConversation,
  useMessages,
  useServerDatabases,
} from "@agenteschat/client";
import { useBrowsableChannels } from "@agenteschat/client/lib/browsable-channels";
import { act, cleanup } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderPage, settle } from "./render";

afterEach(() => cleanup());

/** What each hook hands over, as a screen that shows only its data reads it. */
const READS: Record<string, () => unknown> = {
  "a channel's messages": () => useMessages(ORG_ID, ENG_ID).data,
  "a channel's threads": () => useChannelThreads(ORG_ID, ENG_ID, "all").data,
  "the drive's files": () => useArtifacts(ORG_ID, {}).artifacts,
  "the channels to pick": () => useBrowsableChannels(ORG_ID).data,
  "a question between agents": () => useExchangeConversation(ORG_ID, ENG_ID, "c-1").messages,
  "a server's databases": () => useServerDatabases(ORG_ID, "db-1").data,
};

for (const [name, useRead] of Object.entries(READS))
  test(`${name}, read again with the same answer, draw nobody who shows only them`, async () => {
    const seen: unknown[] = [];
    const Probe = () => {
      seen.push(useRead());
      return null;
    };
    const state = seedState();
    const api = createFakeApi(state);
    api.databases.serverDatabases = async () => ["orders", "people"];
    const consultation = { id: "c-1", status: "answered", question: "Qual o prazo?" };
    api.agents.consultation = (async () => ({ consultation, messages: [] })) as never;
    const { services } = await renderPage(<Probe />, { api, org: true });
    await settle(8);
    expect([name, seen.at(-1)]).not.toEqual([name, undefined]);
    const before = seen.length;
    await act(() => services.queryClient.refetchQueries({ type: "active" }));
    await settle(8);
    expect(seen.length - before).toBe(0);
  });

test("a field read through the hook is watched: who shows that it loads draws as it starts and ends", async () => {
  const seen: boolean[] = [];
  const Probe = () => {
    seen.push(useChannelThreads(ORG_ID, ENG_ID, "all").isFetching);
    return null;
  };
  const api = createFakeApi(seedState());
  // An answer that takes a moment: at once, the start and the end are one draw.
  const read = api.threads.inChannel;
  api.threads.inChannel = async (...args) => {
    await new Promise((r) => setTimeout(r, 20));
    return read(...args);
  };
  const { services } = await renderPage(<Probe />, { api, org: true });
  await act(() => new Promise((r) => setTimeout(r, 60)));
  seen.length = 0;
  await act(() => services.queryClient.refetchQueries({ type: "active" }));
  await settle(8);
  expect(seen).toContain(true);
  expect(seen.at(-1)).toBe(false);
});
