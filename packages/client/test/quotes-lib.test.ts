import { afterEach, expect, test } from "bun:test";
import { parseMarkdown } from "@agenteschat/ui/markdown";
import {
  addQuoteCards,
  forgetAllQuotes,
  forgetQuotes,
  MAX_QUOTES,
  passageOf,
  postedQuotes,
  QUOTE_CHARS,
  type QuoteSource,
  quoteCards,
  quotedMessage,
  quoteLines,
  quotePassage,
  quotesOf,
  removeQuoteCard,
  unquotedMessage,
} from "../src/lib/quotes";

const ID = "0193b6a4-7c1e-7d2a-9f3b-1a2b3c4d5e6f";
const said: QuoteSource = { kind: "message", messageId: ID };
const file: QuoteSource = { kind: "file", artifactId: ID, title: "Plano" };

afterEach(() => forgetAllQuotes());

test("the cards go before the words as quote lines, each at its line", () => {
  expect(quotedMessage([{ text: "Rodar na sexta", source: said }], "Na quinta.")).toEqual({
    body: "> Rodar na sexta\nNa quinta.",
    quotes: [{ text: "Rodar na sexta", source: said, line: 0 }],
  });
  const two = quotedMessage(
    [
      { text: "um\n\ndois", source: said },
      { text: "10h de sábado", source: file },
    ],
    " Segunda, 9h.\nPode ser? ",
  );
  expect(two.body).toBe("> um\n>\n> dois\n\n> 10h de sábado\nSegunda, 9h.\nPode ser?");
  expect(two.quotes.map((q) => q.line)).toEqual([0, 4]);
  expect(parseMarkdown(two.body, { breaks: true }).map((b) => b.type)).toEqual(["quote", "quote", "paragraph"]);
});

test("a quote alone, words alone, and words that open with a quote of their own", () => {
  expect(quotedMessage([{ text: "a", source: said }], "  ").body).toBe("> a");
  expect(quotedMessage([], " oi ")).toEqual({ body: "oi", quotes: [] });
  // Typed by hand: a block of its own, never part of the passage.
  expect(quotedMessage([{ text: "a", source: said }], "> b").body).toBe("> a\n\n> b");
});

test("a message that comes back to the composer gives its cards and its words back", () => {
  const cards = [
    { text: "um", source: said },
    { text: "dois", source: file },
  ];
  const sent = quotedMessage(cards, "certo");
  expect(unquotedMessage(sent.body, { quotes: sent.quotes })).toEqual({ quotes: cards, words: "certo" });
  const alone = quotedMessage(cards, "");
  expect(unquotedMessage(alone.body, { quotes: alone.quotes }).words).toBe("");
  // Written another way, it comes back as it is.
  const older = "certo\n\n> um\nsim";
  expect(unquotedMessage(older, { quotes: [{ text: "um", source: said, line: 2 }] })).toEqual({
    quotes: [],
    words: older,
  });
  expect(unquotedMessage("oi", undefined)).toEqual({ quotes: [], words: "oi" });
});

test("a long passage is cut, an empty one adds nothing", () => {
  const long = quotePassage("a".repeat(QUOTE_CHARS + 50));
  expect(long.length).toBe(QUOTE_CHARS);
  expect(long.endsWith("…")).toBe(true);
  expect(addQuoteCards("c:1", [{ text: "   ", source: said }])).toBe("added");
  expect(quoteCards("c:1")).toEqual([]);
});

test("each draft has its own cards, one per passage and source, until they are taken off or sent", () => {
  addQuoteCards("c:1", [{ text: " primeiro ", source: said }]);
  addQuoteCards("c:1", [
    { text: "primeiro", source: said },
    { text: "primeiro", source: { kind: "message", messageId: "other" } },
  ]);
  addQuoteCards("c:2", [{ text: "outro", source: file }]);
  const [first, second] = quoteCards("c:1");
  expect([first?.text, second?.text]).toEqual(["primeiro", "primeiro"]);
  removeQuoteCard("c:1", first?.id ?? -1);
  expect(quoteCards("c:1")).toEqual(second ? [second] : []);
  forgetQuotes("c:1");
  expect(quoteCards("c:1")).toEqual([]);
  expect(quoteCards("c:2")).toHaveLength(1);
});

test("no more than MAX_QUOTES wait, and the one past them says so", () => {
  const many = Array.from({ length: MAX_QUOTES }, (_, i) => ({ text: `trecho ${i}`, source: said }));
  expect(addQuoteCards("c:1", many)).toBe("added");
  expect(addQuoteCards("c:1", [{ text: "mais um", source: said }])).toBe("full");
  expect(quoteCards("c:1")).toHaveLength(MAX_QUOTES);
});

test("what a message's meta says of its quotes, read with care", () => {
  expect(quotesOf({ quotes: [{ text: "a", line: 0, source: said }, { text: "b" }, null, { text: " " }] })).toEqual([
    { text: "a", line: 0, source: said },
    { text: "b", source: null },
  ]);
  expect(quotesOf({ quotes: "x" })).toEqual([]);
  expect(quotesOf(undefined)).toEqual([]);
});

test("what the post carries: each passage with its source's id; a message still on its way is left out", () => {
  expect(
    postedQuotes({
      quotes: [
        { text: "a", source: { kind: "message", messageId: ID } },
        { text: "b", source: { kind: "file", artifactId: ID } },
        { text: "c", source: { kind: "message", messageId: "local-123" } },
      ],
    }),
  ).toEqual([
    { text: "a", messageId: ID },
    { text: "b", artifactId: ID },
  ]);
  expect(postedQuotes(undefined)).toEqual([]);
});

test("quote lines are another message's only while they say its passage", () => {
  const ada = { type: "agent", id: "a-1" };
  const from = { kind: "message", messageId: ID, threadId: "t-1", author: ada, authorName: "Ada" };
  const text = "- one\n\n  two";
  const meta = {
    quotes: [
      { text: "a file's words", source: { kind: "file", artifactId: ID, title: "Plan" } },
      // Not yet read by the server: no author.
      { text: "bare", source: { kind: "message", messageId: ID } },
      { text, source: from },
      { text: "gone", source: { ...from, deleted: true } },
      { text: "changed", source: { ...from, editedSince: true } },
    ],
  };
  const [block] = parseMarkdown(`${quoteLines(text)}\nAgreed.`, { breaks: true });
  const words = block?.type === "quote" ? block.lines.join("\n") : "";
  expect(passageOf(meta, words)).toEqual({
    text,
    messageId: ID,
    threadId: "t-1",
    author: ada,
    authorName: "Ada",
    edited: false,
    deleted: false,
  } as never);
  expect(passageOf(meta, "gone")).toMatchObject({ deleted: true });
  expect(passageOf(meta, "changed")).toMatchObject({ edited: true });
  for (const other of ["gone today", "a file's words", "bare", ""]) expect(passageOf(meta, other)).toBeNull();
  expect(passageOf(undefined, words)).toBeNull();
});
