import { expect, test } from "bun:test";
import { isLink, marksValid, textRuns } from "@agenteschat/ui/support-writing";
import { applyFormatting, deliveryMarks, rebaseMarks } from "../src/lib/support-writing";

test("editing the beginning or end of a note keeps only intact highlights, even with emoji", () => {
  const text = "  🌱 hello  ";
  const w = { text, marks: [{ start: 5, end: 10, style: "bold" as const }] };
  expect(rebaseMarks(w, "Yes " + text)).toEqual([{ start: 9, end: 14, style: "bold" }]);
  expect(rebaseMarks(w, text.replace("hello", "hi"))).toEqual([]);
  expect(deliveryMarks(w)).toEqual({ marks: [{ start: 3, end: 8, style: "bold" }] });
  expect(marksValid(text, [{ start: 2, end: 3, style: "italic" }])).toBe(false);
  expect(
    textRuns(text, w.marks)
      .map((v) => v.value)
      .join(""),
  ).toBe(text);
  expect(applyFormatting(w, { start: 5, end: 10 }, "bold", 40)).toEqual({ text, marks: [] });
  expect(applyFormatting(w, { start: 5, end: 5 }, "italic", 40)).toBe("selectTextFirst");
});
test("lists keep selected lines, links stay visible and no format exceeds the draft limit", () => {
  const w = { text: "First\nSecond\nThird", marks: [] };
  const range = { start: 0, end: 12 };
  expect(applyFormatting(w, range, "numbered", 60)).toEqual({ text: "1. First\n2. Second\nThird", marks: [] });
  expect(applyFormatting(w, range, "bullet", 19)).toBe("formatLong");
  expect(applyFormatting(w, range, "link", 100)).toBe("selectVisibleLink");
  expect(isLink("https://example.org/path?a=1&b=2")).toBe(true);
  for (const s of ["about:blank", "http://example.org/", "https://a@host.org", "https://example.org/a b"])
    expect(isLink(s)).toBe(false);
});
