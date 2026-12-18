import { expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, render } from "@testing-library/react";
import { CodeBlock } from "@/components/CodeBlock";
import { createI18n } from "@/i18n";

test("long code stays searchable before a shared observer brings it near", async () => {
  await createI18n("pt-BR");
  const saved = globalThis.IntersectionObserver;
  const watchers = new Set<Observer>();
  class Observer {
    targets = new Set<Element>();
    constructor(readonly callback: IntersectionObserverCallback) {
      watchers.add(this);
    }
    observe(el: Element) {
      this.targets.add(el);
    }
    unobserve(el: Element) {
      this.targets.delete(el);
    }
    disconnect() {
      watchers.delete(this);
    }
  }
  globalThis.IntersectionObserver = Observer as unknown as typeof IntersectionObserver;
  try {
    const text = "const answer = 42;\n".repeat(100);
    const blocks = Array.from({ length: 30 }, (_, i) => String(i));
    const view = render(blocks.map((id) => <CodeBlock key={id} text={text} lang="js" />));
    const cards = view.container.querySelectorAll(".code-card");
    const first = cards[0];
    if (!first) throw Error("no card");
    expect(first.querySelector("code")?.textContent).toBe(text);
    expect(view.container.querySelectorAll(".code-tok")).toHaveLength(0);
    expect(watchers.size).toBe(1);
    const [observer] = watchers;
    if (!observer) throw Error("no observer");
    expect(observer.targets.size).toBe(30);
    act(() =>
      observer.callback(
        [{ target: first, isIntersecting: true } as IntersectionObserverEntry],
        observer as unknown as IntersectionObserver,
      ),
    );
    expect(first.querySelector(".code-tok")).toBeTruthy();
    expect(first.querySelector("code")?.textContent).toBe(text);
    expect(observer.targets.size).toBe(29);
    expect(cards[1]?.querySelector(".code-tok")).toBeNull();
    view.unmount();
    expect(watchers.size).toBe(0);
  } finally {
    cleanup();
    globalThis.IntersectionObserver = saved;
  }
});
