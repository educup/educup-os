import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { forgetAllQuotes } from "@agenteschat/client/lib/quotes";
import { forgetReplyDrafts } from "@agenteschat/client/lib/reply-draft";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  forgetAllQuotes();
  forgetReplyDrafts();
  localStorage.clear();
  window.getSelection()?.removeAllRanges();
});

const PLAN_ID = "0193b6a4-7c1e-7d2a-9f3b-1a2b3c4d5e6f";

/** The seed plus one message of João in #general. */
const withPlan = () => {
  const state = seedState();
  state.messages.push({
    id: PLAN_ID,
    channelId: GENERAL_ID,
    threadId: null,
    author: { type: "person", id: "u-joao" },
    body: "Rodar a migração de preços na sexta de manhã. Mandar o e-mail às 10h de sábado.",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date().toISOString(),
  });
  return state;
};

const composer = () => screen().getByRole("combobox", { name: /Mensagem para/ }) as HTMLTextAreaElement;

/** Selects `words` inside the message's text, as a drag would. */
const select = async (words: string) => {
  const text = [...document.querySelectorAll(".ac-msg__text")].find((el) => el.textContent?.includes(words));
  const walker = document.createTreeWalker(text as Node, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node && !node.textContent?.includes(words)) node = walker.nextNode();
  if (!node) throw new Error(`no text with ${words}`);
  const start = node.textContent?.indexOf(words) ?? 0;
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, start + words.length);
  const selection = window.getSelection();
  await act(async () => {
    selection?.removeAllRanges();
    selection?.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
};

const cards = () => [...document.querySelectorAll(".quote-card")];
const type = (value: string) => act(async () => fireEvent.change(composer(), { target: { value } }));
const enter = async () => {
  await act(async () => fireEvent.keyDown(composer(), { key: "Enter" }));
  await settle(4);
};
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(2);
};
const open = async (state = withPlan(), at = GENERAL_ID) => {
  const r = await renderApp(`/org/${ORG_ID}/c/${at}`, { api: createFakeApi(state) });
  await settle(8);
  return { ...r, state };
};
const quote = async (words: string) => {
  await select(words);
  await act(async () => fireEvent.keyDown(document.body, { key: "q" }));
  await settle(2);
};
const posted = (state: ReturnType<typeof withPlan>) =>
  state.calls.filter((c) => c.method === "chat.post").map((c) => c.args[2] as Record<string, unknown>);

describe("Citar: passages over the composer", () => {
  test("by the selection's button and the Q key each passage is a card, the draft as it was, and Enter sends them before the words", async () => {
    const { state } = await open();
    await type("Na quinta");
    composer().setSelectionRange(2, 2);

    await select("na sexta de manhã");
    const range = window.getSelection()?.getRangeAt(0);
    if (!range) throw new Error("missing selection");
    let measures = 0;
    const rect = range.getBoundingClientRect.bind(range);
    range.getBoundingClientRect = () => {
      measures++;
      return rect();
    };
    await act(async () => {
      for (let i = 0; i < 20; i++) fireEvent.scroll(window);
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(measures).toBe(1);
    await click(screen().getByRole("button", { name: /Citar/ }));
    expect(cards().map((c) => c.textContent)).toEqual(["Joãona sexta de manhã"]);
    expect(screen().queryByRole("button", { name: /^Citar/ })).toBeNull();
    // The words and the caret are where they were, and the box has the focus.
    await act(async () => void (await new Promise((resolve) => requestAnimationFrame(resolve))));
    expect(composer().value).toBe("Na quinta");
    expect(composer().selectionStart).toBe(2);
    expect(document.activeElement).toBe(composer());

    await quote("às 10h de sábado");
    expect(cards()).toHaveLength(2);
    await enter();
    const [post] = posted(state);
    expect(post?.body).toBe("> na sexta de manhã\n\n> às 10h de sábado\nNa quinta");
    expect(post?.quotes).toEqual([
      { text: "na sexta de manhã", messageId: PLAN_ID, line: 0 },
      { text: "às 10h de sábado", messageId: PLAN_ID, line: 2 },
    ]);
    expect(cards()).toHaveLength(0);
    expect(composer().value).toBe("");
  });

  test("× and Esc take a card off and leave the words", async () => {
    await open();
    await type("espera");
    await quote("na sexta de manhã");
    await quote("às 10h de sábado");
    await click(screen().getByRole("button", { name: "Remover na sexta de manhã" }));
    expect(cards().map((c) => c.textContent)).toEqual(["Joãoàs 10h de sábado"]);
    await act(async () => fireEvent.keyDown(composer(), { key: "Escape" }));
    expect(cards()).toHaveLength(0);
    expect(composer().value).toBe("espera");
  });

  test("they wait with the draft while the person is elsewhere, and a reply shows beside them", async () => {
    const { router, state } = await open();
    await quote("na sexta de manhã");
    const go = async (to: string) => {
      await act(() => router.navigate({ to } as never));
      await settle(8);
    };
    await go(`/org/${ORG_ID}/notifications`);
    await go(`/org/${ORG_ID}/c/${GENERAL_ID}`);
    expect(cards()).toHaveLength(1);
    const plan = document.querySelector(`[data-message-id="${PLAN_ID}"]`) as HTMLElement;
    await act(async () => fireEvent.pointerEnter(plan));
    await click(within(plan).getByRole("button", { name: "Responder" }));
    expect(document.querySelector(".composer-quote")?.textContent).toContain("Respondendo a João");
    expect(cards()).toHaveLength(1);
    await type("ok");
    await enter();
    expect(posted(state)[0]).toMatchObject({ body: "> na sexta de manhã\nok", replyTo: PLAN_ID });
  });
});

/** #general with João's message and, after it, one of mine with `body` and `meta`. */
const withReply = (body: string, meta: Record<string, unknown>, plan?: string) => {
  const state = withPlan();
  const said = state.messages.at(-1);
  if (said && plan) said.body = plan;
  state.messages.push({
    id: "m-reply",
    channelId: GENERAL_ID,
    threadId: null,
    author: { type: "person", id: state.me?.user.id ?? "" },
    body,
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(Date.now() + 1000).toISOString(),
    meta,
  });
  return state;
};
const from = {
  kind: "message",
  messageId: PLAN_ID,
  threadId: null,
  author: { type: "person", id: "u-joao" },
  authorName: "João",
};
const reply = () => document.querySelector('[data-message-id="m-reply"]') as HTMLElement;

describe("a quoted passage in a message", () => {
  /** What the browser's highlights hold, by name. */
  const lit = new Map<string, { ranges: Range[] }>();
  const names = ["CSS", "Highlight"] as const;
  const before = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
  beforeEach(() => {
    lit.clear();
    const css = Object.create(globalThis.CSS ?? null, { highlights: { value: lit } });
    class FakeHighlight {
      ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    }
    for (const [name, value] of [
      ["CSS", css],
      ["Highlight", FakeHighlight],
    ] as const)
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  });
  afterEach(() => {
    names.forEach((name, i) => {
      const was = before[i];
      if (was) Object.defineProperty(globalThis, name, was);
      else Reflect.deleteProperty(globalThis, name);
    });
  });
  const litWords = () => [...lit.values()].flatMap((h) => h.ranges.map((r) => r.toString()));
  const pressQuote = async () => {
    await click(within(reply()).getByRole("button", { name: /^Resposta a João: / }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 80)));
  };

  test("it says whose words they are, and a press lights them in the original", async () => {
    await open(
      withReply(
        "> migração de preços na sexta\nNa quinta.",
        { quotes: [{ text: "migração de preços na sexta", line: 0, source: from }] },
        "Rodar a **migração** de [preços](https://example.com/p) na sexta.",
      ),
    );
    const block = reply().querySelector("blockquote");
    expect(block?.className).toBe("md__original");
    expect(block?.querySelector(".fwd-from__name")?.textContent).toBe("João");
    expect(block?.querySelector(".fwd__words")?.textContent).toBe("migração de preços na sexta");
    await pressQuote();
    expect(litWords()).toEqual(["migração de preços na sexta"]);
    const original = document.querySelector(`[data-message-id="${PLAN_ID}"]`);
    expect(original?.hasAttribute("data-message-focus")).toBe(true);
  });

  test("one said in a thread opens the thread, with its words lit there", async () => {
    const state = withReply("> dentro da thread\nVi.", {
      quotes: [{ text: "dentro da thread", line: 0, source: { ...from, messageId: "m-in", threadId: PLAN_ID } }],
    });
    state.messages.push({
      id: "m-in",
      channelId: GENERAL_ID,
      threadId: PLAN_ID,
      author: { type: "person", id: "u-joao" },
      body: "Isto foi dito dentro da thread, ontem.",
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: new Date().toISOString(),
    });
    await open(state);
    await pressQuote();
    await settle(12);
    await act(() => new Promise((resolve) => setTimeout(resolve, 80)));
    expect(screen().getByRole("complementary", { name: "Thread" })).toBeTruthy();
    expect(litWords()).toEqual(["dentro da thread"]);
  });

  test("words an edit took away: the message lights as a whole, as for a reply", async () => {
    await open(withReply("> na segunda\nNa quinta.", { quotes: [{ text: "na segunda", line: 0, source: from }] }));
    await pressQuote();
    expect(litWords()).toEqual([]);
    expect(document.querySelector(`[data-message-id="${PLAN_ID}"]`)?.hasAttribute("data-message-focus")).toBe(true);
  });

  test("a quote typed by hand stays a plain one, and one with no source leads nowhere", async () => {
    await open(
      withReply("> à mão\n\n> na sexta de manhã\nNa quinta.", { quotes: [{ text: "na sexta de manhã", line: 2 }] }),
    );
    const [typed, passage] = reply().querySelectorAll("blockquote");
    expect(typed?.className).toBe("");
    expect(passage?.className).toBe("passage");
    expect(within(reply()).queryByRole("button", { name: /^Resposta a/ })).toBeNull();
  });

  test("an original that is gone: nothing is said, and the quote stops leading there", async () => {
    const missing = { ...from, messageId: "0193b6a4-7c1e-7d2a-9f3b-00000000dead" };
    await open(
      withReply("> na sexta de manhã\nNa quinta.", {
        quotes: [{ text: "na sexta de manhã", line: 0, source: missing }],
      }),
    );
    await pressQuote();
    await settle(6);
    expect(document.body.textContent).not.toContain("não está disponível");
    expect(within(reply()).queryByRole("button", { name: /^Resposta a/ })).toBeNull();
    expect(reply().querySelector("blockquote .fwd-from__name")?.textContent).toBe("João");
    expect(reply().querySelector("blockquote .fwd__words")?.textContent).toBe("na sexta de manhã");
  });

  test("a file's passage opens the file", async () => {
    const source = { kind: "file", artifactId: "f-1", title: "Plano" };
    await open(withReply("> frete\nconfere?", { quotes: [{ text: "frete", line: 0, source }] }));
    const link = reply().querySelector<HTMLAnchorElement>(".passage a");
    expect(link?.textContent).toBe("Plano");
    expect(link?.getAttribute("href")).toContain("f-1");
  });
});
