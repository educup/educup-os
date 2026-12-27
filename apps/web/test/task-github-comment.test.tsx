import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};

/** Task #131's conversation, open on its page, with a comment from GitHub in it. */
async function talk(github: { repository: string; public: boolean } | null) {
  const state = seedState();
  const api = createFakeApi(state);
  const issue = await api.issues.get(ORG_ID, 131);
  const at = await api.issues.conversation(ORG_ID, issue.id);
  const said = (id: string, over: Partial<Message>) =>
    state.messages.push({
      id,
      channelId: at.channelId,
      threadId: at.rootId,
      author: { type: "person", id: "u-joao" },
      body: id,
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: new Date().toISOString(),
      ...over,
    } as Message);
  const url = "https://github.com/acme/api/issues/9#issuecomment-1";
  said("From there", { meta: { githubComment: { way: "in", url, login: "joao-dev" } } });
  said("Refused", { meta: { githubComment: { way: "out", url: null, state: "failed" } } });
  const get = api.threads.get;
  api.threads.get = async (...args) => ({ ...(await get(...args)), github });
  const posts: Parameters<typeof api.chat.post>[2][] = [];
  const post = api.chat.post;
  api.chat.post = async (org, channel, input) => {
    posts.push(input);
    return post(org, channel, input);
  };
  await renderApp(`/org/${ORG_ID}/issues/131`, { api });
  await settle(8);
  await act(async () => fireEvent.mouseDown(screen().getByRole("tab", { name: /^Conversa/ }), { button: 0 }));
  await settle(8);
  const pane = document.querySelector<HTMLElement>(".task-talk") as HTMLElement;
  const send = async (text: string) => {
    const box = pane.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => fireEvent.change(box, { target: { value: text } }));
    await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
    await settle(6);
  };
  return { pane, posts, send, url };
}

describe("a task's comments and its GitHub issue (ADR 0328)", () => {
  test("off for every message until I turn it on, and off again after it", async () => {
    const { pane, posts, send, url } = await talk({ repository: "acme/api", public: false });
    const also = () => within(pane).getByRole("switch", { name: "Também no GitHub" });
    expect(also().getAttribute("aria-checked")).toBe("false");
    await send("Só entre nós");
    await click(also());
    expect(pane.textContent).toContain("Como comentário em acme/api");
    await send("Para o cliente");
    expect(also().getAttribute("aria-checked")).toBe("false");
    await send("De novo entre nós");
    expect(posts.map((p) => [p.body, p.github])).toEqual([
      ["Só entre nós", undefined],
      ["Para o cliente", { confirmPublic: false }],
      ["De novo entre nós", undefined],
    ]);
    const there = within(pane).getByRole("link", { name: "Escrito no GitHub por joao-dev" });
    expect(there.getAttribute("href")).toBe(url);
    expect(pane.textContent).toContain("Não chegou ao GitHub");
  });

  test("a public repository is said before anything goes; a task off GitHub offers nothing", async () => {
    const open = await talk({ repository: "acme/open", public: true });
    await click(within(open.pane).getByRole("switch", { name: "Também no GitHub" }));
    expect(open.pane.textContent).toContain("acme/open é público: qualquer pessoa pode ler");
    await open.send("Olá");
    expect(open.posts[0]?.github).toEqual({ confirmPublic: true });
    cleanup();
    const none = await talk(null);
    expect(within(none.pane).queryByRole("switch", { name: "Também no GitHub" })).toBeNull();
  });
});
