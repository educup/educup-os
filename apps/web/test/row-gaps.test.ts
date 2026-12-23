import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { settleGaps, watchGaps } from "@/chat/row-gaps";

afterEach(() => {
  document.body.innerHTML = "";
});

const el = (className: string) => {
  const e = document.createElement("div");
  e.className = className;
  return e;
};
const list = (...classes: string[]) => {
  const l = el("channel__messages");
  l.append(...classes.map(el));
  document.body.append(l);
  return l;
};
const said = (l: Element) => [...l.children].map((c) => c.getAttribute("data-after"));

describe("what stands before each thing in a conversation's list", () => {
  test("each kind of neighbour: the spacer, a message, a quiet line; nothing after a day or the Novas line", () => {
    const l = list(
      "channel__spacer",
      "ac-divider",
      "ac-msg",
      "ac-msg",
      "cn-line",
      "cn-line",
      "channel__unread",
      "ac-msg",
    );
    watchGaps(l);
    expect(said(l)).toEqual([null, "spacer", null, "message", "message", "line", "line", null]);
  });

  test("an older page landing on top changes the row that was first, and no other is touched", () => {
    const l = list("channel__spacer", "ac-msg", "ac-msg", "ac-msg");
    watchGaps(l);
    const written: Element[] = [];
    for (const c of l.children) {
      const own = c.setAttribute.bind(c);
      c.setAttribute = (name, value) => {
        written.push(c);
        own(name, value);
      };
    }
    const first = l.children[1] as Element;
    first.before(el("ac-divider"), el("ac-msg"));
    settleGaps(l);
    expect(said(l)).toEqual([null, "spacer", null, "message", "message", "message"]);
    expect(written).toEqual([first]);
  });

  test("a row that goes leaves the next one after what was before it; one that moves takes its new place", () => {
    const l = list("ac-msg", "cn-line", "ac-msg", "cn-line");
    watchGaps(l);
    l.children[1]?.remove();
    settleGaps(l);
    expect(said(l)).toEqual([null, "message", "message"]);
    l.prepend(l.children[2] as Element);
    settleGaps(l);
    expect(said(l)).toEqual([null, "line", "message"]);
  });

  test("with nobody measuring, it is said before the browser draws; once stopped, no more", async () => {
    const l = list("ac-msg");
    const stop = watchGaps(l);
    l.append(el("ac-msg"));
    await Bun.sleep(0);
    expect(said(l)).toEqual([null, "message"]);
    stop?.();
    l.append(el("ac-msg"));
    await Bun.sleep(0);
    expect(said(l)).toEqual([null, "message", null]);
  });
});
