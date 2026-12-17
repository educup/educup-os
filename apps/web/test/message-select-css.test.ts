import { describe, expect, test } from "bun:test";

const ROOT = new URL("../../../", import.meta.url).pathname;

/** Each rule's selectors and its `user-select`, comments left out. */
async function userSelect(path: string) {
  const css = (await Bun.file(ROOT + path).text()).replace(/\/\*[\s\S]*?\*\//g, "");
  const out = new Map<string, string>();
  for (const [, list = "", body = ""] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const value = /(?:^|;)\s*user-select\s*:\s*([a-z]+)/.exec(body)?.[1];
    if (!value) continue;
    for (const selector of list.split(",")) out.set(selector.trim(), value);
  }
  return out;
}

describe("copying a message gives its text, never blank lines after it", () => {
  test("the row's chrome selects nothing; its text and its cards' text still select", async () => {
    const rules = await userSelect("packages/ui/src/styles/components.css");
    for (const selector of [
      ".ac-msg__head",
      ".ac-msg__foot",
      ".ac-msg__actions",
      ".ac-msg .ac-visually-hidden",
      ".ac-msg .ac-reacts",
      ".ac-msg .ac-receipt",
      ".ac-msg .ac-btn",
      ".ac-msg .ac-tools__head",
    ])
      expect([selector, rules.get(selector)]).toEqual([selector, "none"]);
    // A routine's report, a consulted agent's answer, a failure's reason: real text inside the row, copyable.
    for (const selector of [".ac-msg", ".ac-msg__body", ".ac-msg__text", ".ac-msg__error", ".cn-report"])
      expect([selector, rules.get(selector)]).toEqual([selector, undefined]);
  });

  test("a code or table card's label is the card's chrome, not its text", async () => {
    const rules = await userSelect("apps/web/src/layout.css");
    for (const selector of [".code-card__lang", ".table-card__label"])
      expect([selector, rules.get(selector)]).toEqual([selector, "none"]);
  });
});

test("message text, drafts and Inbox replies use the same selection pair outside forced colors", async () => {
  for (const [path, selectors] of [
    ["packages/ui/src/styles/components.css", [".ac-msg *", ".ac-composer textarea"]],
    ["apps/web/src/pages/notifications.css", [".ib-read *", ".nt-cmp textarea"]],
  ] as const) {
    const css = await Bun.file(ROOT + path).text();
    const rule = css.match(/@media \(forced-colors: none\)\s*\{\s*([^{}]+)::selection\s*\{([^}]+)\}/);
    for (const selector of selectors) expect(rule?.[1]).toContain(selector);
    expect(rule?.[2]).toContain("background-color: var(--selection-bg)");
    expect(rule?.[2]).toContain("color: var(--selection-ink)");
  }
});
