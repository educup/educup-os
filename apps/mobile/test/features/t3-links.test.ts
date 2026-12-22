import { expect, test } from "bun:test";
import { parseInline } from "../../src/features/chat/logic";

test("a T3 Code thread in a message is a link to its page, which its app takes", () => {
  expect(parseInline("Delegado al hilo [Exam limits](t3-thread://v2/env-1/thread-1).")).toEqual([
    { kind: "text", text: "Delegado al hilo " },
    { kind: "link", text: "Exam limits", href: "https://app.t3.codes/threads/env-1/thread-1" },
    { kind: "text", text: "." },
  ]);
  expect(parseInline("[New](t3-thread://v2/a/b?prompt=x)")).toEqual([{ kind: "text", text: "New" }]);
});
