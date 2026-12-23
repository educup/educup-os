import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findChrome, launch } from "../../../scripts/geometry/check";
import { splitLists, splitSheetLists, weigh } from "../vite-css-lists";
import { builtCss } from "./built-css";

describe("a rule whose last part is a list", () => {
  test("becomes one selector per member, each with the list's weight", () => {
    expect(splitLists(".row>:is(.a,.b)")).toEqual([".row>.a", ".row>.b"]);
    expect(splitLists(".row :is(.a,.b.c):hover")).toEqual([".row .a:not(._):hover", ".row .b.c:hover"]);
    expect(splitLists(":is(.a,.b input):disabled")).toEqual([".a:not(_):disabled", ".b input:disabled"]);
    expect(splitLists("*:is(.a,.b)")).toEqual([".a", ".b"]);
  });

  test("a member heavier in tags and lighter in classes, one with a path of its own and :where() keep a list of one", () => {
    expect(splitLists(".row>:is(.a,button)")).toEqual([".row>.a", ".row>:where(button):not(._)"]);
    expect(splitLists(".row>:is(.a .b,.c .d)")).toEqual([".row>:is(.a .b)", ".row>:is(.c .d)"]);
    expect(splitLists(".row>:where(.a,ul)")).toEqual([".row>:where(.a)", ".row>:where(ul)"]);
  });

  test("what can't be filed stands beside the members that can, and a list in a list is split too", () => {
    expect(splitLists(".row>:is(.a,:hover)")).toEqual([".row>.a", ".row>:hover"]);
    expect(splitLists(".row>:is(.a,:is(.b,.c))")).toEqual([".row>.a", ".row>.b", ".row>.c"]);
    expect(splitLists(":is(.a,.b .c>*)")).toEqual([".a:not(._)", ".b .c>*"]);
  });

  test("a selector an older browser can't read has a rule of its own", () => {
    // A browser without `:has()` drops a list's member, but a rule whole.
    expect(splitLists(":is(.a:has(.x),.b.c)")).toEqual([".a:has(.x)", ".b.c"]);
    expect(splitSheetLists(":is(.a:has(.x),.b.c),.d{top:0}")).toBe(".b.c,.d{top:0}.a:has(.x){top:0}");
    // Written on its own, it stands where it stood.
    expect(splitSheetLists(".a:has(.x),.r :is(.b,.c){top:0}")).toBe(".a:has(.x),.r .b,.r .c{top:0}");
  });

  test("a pseudo-element stays last, in either spelling", () => {
    expect(splitLists(":is(.a,.b):after")).toEqual([".a:after", ".b:after"]);
    expect(splitLists(".row :is(.a,.b)::before")).toEqual([".row .a::before", ".row .b::before"]);
  });

  test("one a browser files already, or that can't be read whole, stays as written", () => {
    for (const kept of [
      ".row>.icon:is(.a,.b)",
      "button:is(.a,.b)",
      ".row>:is(.a)",
      ".row>*",
      ".row>:is(:hover,:focus)",
      ".row>:not(.a,.b)",
      ".row>:is(.a,.b):-moz-any-link",
      ".row>:is(.a:state(x),.b)",
      ".row>:is(.a,.b)::part(x):hover",
      "&>:is(.a,.b)",
      ":is(svg|a,.b)",
      ":is(.a,)",
    ])
      expect(splitLists(kept)).toEqual([kept]);
  });

  test("commas and brackets inside :not(), attribute values and escapes cut nothing", () => {
    expect(splitLists(".r :is(.a:not(.x,.y),.b.c)")).toEqual([".r .a:not(.x,.y)", ".r .b.c"]);
    expect(splitLists('.r :is([title="a,b)"],.b)')).toEqual(['.r [title="a,b)"]', ".r .b"]);
    expect(splitLists(".r :is(.w\\,x,.b)")).toEqual([".r .w\\,x", ".r .b"]);
  });

  test("weights", () => {
    expect(weigh("#a .b>c:hover")).toEqual([1, 2, 1]);
    expect(weigh(":is(.a,#b c):not(.x .y)")).toEqual([1, 2, 1]);
    expect(weigh(":where(#a) li:nth-child(2n+1)::before")).toEqual([0, 1, 2]);
    expect(weigh("li:nth-child(2 of .a)")).toBeNull();
  });
});

describe("a sheet", () => {
  test("keeps its rules, their order and their blocks, inside @media, @supports, @layer and @container", () => {
    const css =
      "a{b:c}@layer base{.r>:is(.a,.b){d:e}}@media (width<=9px){@supports (top:1lh){:is(.a,.b),.z{f:g}}}@container x (width>1px){.r :is(.a,.b){h:i}}.t{j:k}";
    expect(splitSheetLists(css)).toBe(
      "a{b:c}@layer base{.r>.a,.r>.b{d:e}}@media (width<=9px){@supports (top:1lh){.a,.b,.z{f:g}}}@container x (width>1px){.r .a,.r .b{h:i}}.t{j:k}",
    );
  });

  test("leaves nesting, keyframes, statements and strings alone", () => {
    for (const css of [
      ".r :is(.a,.b){color:red;&:hover{color:blue}}",
      "@keyframes x{0%,to{top:0}}",
      '@import "a.css";@layer a,b;@charset "x";',
      '@font-face{src:url(data:font/woff2;base64,AA==)}.a::after{content:"};:is(.a,.b){"}',
      "@scope (.x) to (.y){:is(.a,.b){top:0}}",
      "/* :is(.a,.b){ */.c{top:0}",
    ])
      expect(splitSheetLists(css)).toBe(css);
  });
});

/** The rules of a sheet in order, each selector list with the at-rules around it. */
function rulesOf(css: string): string[] {
  return [...css.matchAll(/([^{};]*)\{/g)].map((m) => (m[1] ?? "").trim());
}

let chrome: string | null = null;
try {
  chrome = findChrome();
} catch {
  // No Chrome on this machine: CI's has one.
}

test.skipIf(!chrome)(
  "in the app's own built sheets every split rule takes the same elements with the same weight, in Chrome",
  async () => {
    const before = await builtCss("src/styles.css", "src/pages/issues.css", "src/components/request-card.css");
    const after = splitSheetLists(before);
    // A rule becomes itself, or two in its place: what an older browser can't read stands apart.
    const was = rulesOf(before);
    const became = was.map((s) => (s.startsWith("@") ? [s] : rulesOf(splitSheetLists(`${s}{top:0}`))));
    expect(rulesOf(after)).toEqual(became.flat());
    const pairs = was.flatMap((s, i) => (became[i]?.join() === s ? [] : [[s, became[i]?.join(",") ?? ""]]));
    expect(pairs.length).toBeGreaterThan(100);

    const work = mkdtempSync(join(tmpdir(), "css-lists-"));
    const browser = await launch(chrome as string, join(work, "chrome"));
    try {
      const { targetId } = await browser.send<{ targetId: string }>("Target.createTarget", {
        url: "about:blank",
      });
      const { sessionId } = await browser.send<{ sessionId: string }>("Target.attachToTarget", {
        targetId,
        flatten: true,
      });
      const { result, exceptionDetails } = await browser.send<{
        result: { value: { taken: number; wrong: string[] } };
        exceptionDetails?: { exception?: { description?: string } };
      }>(
        "Runtime.evaluate",
        { expression: `(${compareInPage})(${JSON.stringify(pairs)})`, returnByValue: true },
        sessionId,
      );
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description);
      expect(result.value.wrong).toEqual([]);
      // The elements made from the selectors are taken by nearly all of them, so the comparison says something.
      expect(result.value.taken).toBeGreaterThan(pairs.length * 0.7);
    } finally {
      browser.close(9);
      rmSync(work, { recursive: true, force: true });
    }
  },
  30_000,
);

/**
 * Runs in the page: for each pair, elements made from both selectors' own words (and near misses of them), then which
 * ones each takes, and which wins when both set one property, in either order: with the same weight, always the later.
 */
function compareInPage(pairs: [string, string][]) {
  const cut = (text: string, at: RegExp) => {
    const out: string[] = [];
    let depth = 0;
    let from = 0;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "\\") i++;
      else if ("([".includes(text[i] as string)) depth++;
      else if (")]".includes(text[i] as string)) depth--;
      else if (!depth && at.test(text[i] as string)) {
        out.push(text.slice(from, i));
        from = i + 1;
      }
    }
    return [...out, text.slice(from)];
  };
  /** One selector without its lists: a selector per way through them. */
  const ways = (selector: string): string[] => {
    const at = /:(?:is|where)\(/.exec(selector);
    if (!at) return [selector];
    let end = at.index + at[0].length;
    for (let depth = 1; depth; end++) {
      if (selector[end] === "\\") end++;
      else if (selector[end] === "(") depth++;
      else if (selector[end] === ")") depth--;
    }
    const inside = selector.slice(at.index + at[0].length, end - 1);
    return cut(inside, /,/)
      .slice(0, 6)
      .flatMap((m) => ways(selector.slice(0, at.index) + m + selector.slice(end)));
  };
  const element = (part: string) => {
    const words = part.replace(/::?[\w-]+(\((?:[^()]|\([^()]*\))*\))?/g, "");
    const el = document.createElement(/^[a-z][\w-]*/i.exec(words)?.[0] ?? "div");
    for (const m of words.matchAll(/\.((?:[\w-]|\\.)+)/g)) el.classList.add((m[1] ?? "").replace(/\\/g, ""));
    for (const m of words.matchAll(/\[([\w-]+)(?:[~^$*|]?=["']?([^"'\]]*)["']?)?\]/g))
      el.setAttribute(m[1] ?? "", m[2] ?? "");
    return el;
  };
  const build = (selector: string, host: Element) => {
    const marks =
      selector.replace(/\[[^\]]*\]|\([\s\S]*?\)/g, (s) => "_".repeat(s.length)).match(/\s*[>+~]\s*|\s+/g) ?? [];
    const parts = cut(selector, /[\s>+~]/).filter(Boolean);
    let at: Element = host;
    parts.forEach((part, i) => {
      const el = element(part);
      if (i && /[+~]/.test(marks[i - 1] ?? "")) at.after(el);
      else at.append(el);
      at = el;
    });
  };
  document.open();
  document.write("<!doctype html><title>lists</title><body>");
  document.close();
  const sheet = document.head.appendChild(document.createElement("style"));
  const wrong: string[] = [];
  let taken = 0;
  for (const [was, is] of pairs) {
    document.body.replaceChildren();
    for (const one of cut(was, /,/).flatMap(ways)) {
      try {
        build(one, document.body.appendChild(document.createElement("div")));
        // Near misses: the same without its first word, and its last part alone.
        const parts = cut(one, /[\s>+~]/).filter(Boolean);
        build(parts.slice(1).join(" "), document.body.appendChild(document.createElement("div")));
        build(parts.at(-1) ?? "", document.body.appendChild(document.createElement("div")));
      } catch {
        // A selector of the page itself (`html[…]`) makes nothing here.
      }
    }
    const all = [document.documentElement, ...document.querySelectorAll("*")];
    const pseudo = /::?(before|after|first-line|first-letter|placeholder|selection|marker|backdrop)\b/.exec(was)?.[1];
    const read = (css: string) => {
      sheet.textContent = css;
      return all.map((el) => getComputedStyle(el, pseudo ? `::${pseudo}` : null).getPropertyValue("--w")).join();
    };
    const [a, b] = [read(`${was}{--w:1}`), read(`${is}{--w:1}`)];
    if (a !== b) wrong.push(`${was} takes other elements than ${is}`);
    else if (a !== read(`${is}{--w:2}${was}{--w:1}`) || a !== read(`${was}{--w:2}${is}{--w:1}`))
      wrong.push(`${was} weighs other than ${is}`);
    if (a.includes("1")) taken++;
  }
  return { taken, wrong };
}
