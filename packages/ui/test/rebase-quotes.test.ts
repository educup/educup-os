import { expect, test } from "bun:test";
import { rebaseQuotedPassages } from "../src/markdown";

const quote = (text: string, line?: number) => ({ text, line, from: "m-1" });
const lines = (before: string, after: string, quotes: { text: string; line?: number }[]) =>
  rebaseQuotedPassages(before, after, quotes).map((q) => q.line);

test("an edit after the quotes leaves them, one before moves them", () => {
  const before = "> um\nsim\n\n> dois\nnão";
  const quotes = [quote("um", 0), quote("dois", 3)];
  expect(lines(before, "> um\nsim\n\n> dois\nnão, nunca", quotes)).toEqual([0, 3]);
  expect(lines(before, "> um\nsim\ne talvez\n\n> dois\nnão", quotes)).toEqual([0, 4]);
  expect(lines(before, "Olá\n\n> um\nsim\n\n> dois\nnão", quotes)).toEqual([2, 5]);
});

test("changes above and below at once: the passage is found by its words", () => {
  expect(lines("a\n\n> um\nb", "a, e\nmais\n\n> um\nb, e mais", [quote("um", 2)])).toEqual([3]);
});

test("a passage taken out or rewritten keeps its source and loses its line", () => {
  const [gone] = rebaseQuotedPassages("> um\nsim", "sim", [quote("um", 0)]);
  expect(gone).toEqual({ text: "um", line: undefined, from: "m-1" });
  expect(lines("> um\nsim", "> uma coisa\nsim", [quote("um", 0)])).toEqual([undefined]);
});

test("the same words typed above never take a passage's place", () => {
  expect(lines("> um\nsim", "> um\nmeu\n\n> um\nsim", [quote("um", 0)])).toEqual([0]);
  expect(lines("oi\n\n> um\nsim", "> um\n\noi\n\n> um\nsim", [quote("um", 2)])).toEqual([4]);
});
