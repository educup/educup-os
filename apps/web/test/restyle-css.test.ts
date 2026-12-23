import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { join } from "node:path";
import { Glob } from "bun";

/*
 * What a change on a page restyles. Chrome files a rule under the parts of its selector that can change, with what the
 * rule may then restyle: the classes, attributes and tags its last part names, or everything inside when that part
 * names none (`> *`, `> :first-child`). For `:has()`, for the pseudo-classes and for a sibling with no class of its own
 * (`* + *`) it keeps ONE such list for the whole app, so a single rule of that kind makes every change, on any screen,
 * restyle everything around it: opening a channel restyled the whole page forty times.
 */

const ROOT = join(import.meta.dir, "../../..");
const web = createRequire(import.meta.url);
const { transform } = createRequire(web.resolve("vite"))("lightningcss") as {
  transform: (options: object) => unknown;
};

interface Part {
  type: string;
  kind?: string;
  value?: string;
  name?: string;
  selectors?: Part[][];
}
interface Split {
  parts: Part[][];
  combinators: string[];
}

function split(selector: Part[]): Split {
  const out: Split = { parts: [[]], combinators: [] };
  for (const p of selector) {
    if (p.type === "combinator" && p.value !== "pseudo-element") {
      out.combinators.push(p.value ?? "");
      out.parts.push([]);
    } else if (p.type !== "combinator") out.parts.at(-1)?.push(p);
  }
  return out;
}
const lastOf = (selector: Part[]) => split(selector).parts.at(-1) ?? [];
const isAny = (p: Part) => p.kind === "is" || p.kind === "where";

/** Whether a part names something Chrome can look for: a class, an id, an attribute, and a tag unless `tags` is off. */
const names = (part: Part[], tags = true): boolean =>
  part.some(
    (p) =>
      ["class", "id", "attribute"].includes(p.type) ||
      (tags && p.type === "type") ||
      (isAny(p) && (p.selectors ?? []).every((s) => names(lastOf(s), tags))),
  );

/**
 * Where a box stands among its siblings changes for boxes that hold whole pages too (a menu's focus guard at the top of
 * the body), so there a tag that is everywhere, or having any class, names nothing.
 */
const PLACE = /^:(?:first|last|nth)-/;
const EVERYWHERE = new Set(["div", "span", "svg", "path", "img", "a", "b", "i", "p", "button"]);
const namesOneKind = (part: Part[]): boolean =>
  part.some(
    (p) =>
      ["class", "id"].includes(p.type) ||
      (p.type === "attribute" && p.name !== "class") ||
      (p.type === "type" && !EVERYWHERE.has(p.name ?? "")) ||
      (isAny(p) && (p.selectors ?? []).every((s) => namesOneKind(lastOf(s)))),
  );

/** The state a part reads whose list is shared by every rule: `:has()` and the pseudo-classes, inside `:not()` too. */
const shared = (part: Part[]): string[] =>
  part.flatMap((p) => {
    if (p.type !== "pseudo-class" || p.kind === "root") return [];
    if (p.kind === "has") return [":has()"];
    if (isAny(p) || p.kind === "not") return (p.selectors ?? []).flatMap((s) => split(s).parts.flatMap(shared));
    return [`:${p.kind}`];
  });

/** What makes a selector restyle everything inside what changed, or null. */
export function restylesAll(selector: Part[]): string | null {
  const { parts, combinators } = split(selector);
  const last = parts.at(-1) ?? [];
  if (!namesOneKind(last)) {
    const place = parts
      .slice(0, -1)
      .flatMap(shared)
      .find((state) => PLACE.test(state));
    if (place) return place;
  }
  // Every such rule shares one list, so a loose last part in any of them marks all that stands inside the siblings. A
  // paragraph is no loose one: a row holds one or two.
  const loose = combinators.some((c, i) => c.endsWith("sibling") && !names(parts[i] ?? [], false));
  if (loose && !namesOneKind(last) && !last.some((p) => p.type === "type" && p.name === "p"))
    return "a sibling with no class";
  if (names(last)) return null;
  for (const [i] of combinators.entries()) {
    const left = parts[i] ?? [];
    const state = shared(left)[0];
    if (state) return state;
  }
  return null;
}

/**
 * A sibling rule Chrome tries in every box: its last part names no class, and no class stands over the siblings to rule
 * a box out. Tried once in a box, whatever is added to it later restyles what follows (a menu's focus guard at the top
 * of the body: the whole page).
 */
export function siblingAnywhere(selector: Part[]) {
  const { parts, combinators } = split(selector);
  if (!combinators.at(-1)?.endsWith("sibling") || names(parts.at(-1) ?? [], false)) return false;
  const over = combinators.findLastIndex((c) => !c.endsWith("sibling"));
  return !parts.slice(0, over + 1).some((part) => names(part, false));
}

/**
 * The boxes that hold a whole page: a rule under one that asks `:has()` looks through the page on every change. So does
 * a bare `:has()`, which every box asks.
 */
const PAGE = new Set(["shell", "shell__work", "shell__pages", "shell__main", "shell__main--chat", "sidebar"]);
const holdsPage = (part: Part[]) =>
  part.some(
    (p) =>
      (p.type === "class" && PAGE.has(p.name ?? "")) ||
      (p.type === "type" && ["html", "body"].includes(p.name ?? "")) ||
      p.kind === "root",
  );

/**
 * Firefox reads a selector from its end, and a box whose child asked once about what stands before it is marked for good:
 * from then on, a child added or taken away restyles all that follow, whole. It leaves a rule out where no box above has
 * its class, so one under a list or a card asks there alone. Under a box that holds the page, a last part any element
 * could be asks everywhere: in a conversation's list, in a page's columns.
 */
export function marksEveryBox(selector: Part[]) {
  const { parts, combinators } = split(selector);
  if (!combinators.at(-1)?.endsWith("sibling") || names(parts.at(-1) ?? [])) return false;
  const over = combinators.findLastIndex((c) => !c.endsWith("sibling"));
  return parts.slice(0, over + 1).every((part) => !names(part, false) || holdsPage(part));
}

function restylesPage(selector: Part[]) {
  const { parts } = split(selector);
  return parts.slice(0, -1).some((part) => (holdsPage(part) || !names(part)) && shared(part).includes(":has()"));
}

/**
 * `:has()` that reads an inline style: every style a script sets, each frame of a drag, a glide or a resize, then has
 * the browser ask again, and restyle, whatever asks a `:has()` over it (<html>, the shell, the page).
 */
const readsStyle = (selector: Part[], inside = false): boolean =>
  selector.some(
    (p) =>
      (inside && p.type === "attribute" && p.name === "style") ||
      (p.selectors ?? []).some((s) => readsStyle(s, inside || p.kind === "has")),
  );

/**
 * What is all over a page. `:hover` keeps one list for the app too: one rule from a hovered part to a tag or a class of
 * these, and every box with a hover of its own restyles each of them it holds, as the pointer enters and leaves it. The
 * hovered part sets a property on itself instead, and what it holds reads it.
 */
const COMMON = new Set("ac-icon ac-avatar ac-avatar__initials ac-avatar__canvas ac-btn ac-chip ac-check".split(" "));
const RARE = new Set(["pre", "textarea"]);
function hoversAll(selector: Part[]) {
  const { parts } = split(selector);
  const last = parts.at(-1) ?? [];
  const own = (part: Part[]): boolean =>
    part.some(
      (p) =>
        ["id", "attribute"].includes(p.type) ||
        (p.type === "type" && RARE.has(p.name ?? "")) ||
        (p.type === "class" && !COMMON.has(p.name ?? "")) ||
        (isAny(p) && (p.selectors ?? []).every((s) => own(lastOf(s)))),
    );
  return !own(last) && parts.slice(0, -1).some((part) => shared(part).includes(":hover"));
}

/**
 * WebKit, which the desktop app draws with on a Mac and on Linux. A part that asks `:has()` for something anywhere in it,
 * with the styled part further in: it goes through the whole page each time such a thing comes or goes, so the thing
 * must have a name or a place of its own (`:has(p)`, `:has(:nth-child(3))` and `:has([data-state="open"])` have none).
 * The focus comes and goes one at a time, so asking for it is no such cost.
 */
const STATE = /^(?:data-state|aria-|role$|type$|disabled$|tabindex$|href$)/;
export function asksPage(selector: Part[]): boolean {
  const { parts } = split(selector);
  const inside = (part: Part[]): Part[][] =>
    part.flatMap((p) => {
      if (p.kind === "has") return p.selectors ?? [];
      return isAny(p) || p.kind === "not" ? (p.selectors ?? []).flatMap((s) => split(s).parts.flatMap(inside)) : [];
    });
  return parts.slice(0, -1).some((part) =>
    inside(part).some((asked) => {
      const { parts: way } = split(asked.filter((p) => p.kind !== "scope"));
      const named = (p: Part) =>
        ["class", "id"].includes(p.type) || (p.type === "attribute" && !STATE.test(p.name ?? "")) || isAny(p);
      return way.length === 1 && !(way[0] ?? []).some((p) => named(p) || p.kind?.startsWith("focus"));
    }),
  );
}
/**
 * One `:where()` with a way inside, a last part with no name, and nothing before it: WebKit tries it on every element,
 * and one that asks for the first child marks every box on the page, <body> with them (a menu's focus guard goes there).
 */
export function hidesWay(selector: Part[]): boolean {
  const { parts } = split(selector);
  const [only] = parts;
  if (parts.length > 1 || only?.some((p) => p.type !== "pseudo-class")) return false;
  return (only ?? []).some(
    (p) => p.kind === "where" && (p.selectors ?? []).some((s) => split(s).parts.length > 1 && !names(lastOf(s))),
  );
}

/**
 * What a menu or a dialog changes on itself as it opens and closes: a rule from one of these to a tag that is
 * everywhere looks at every such tag in all it holds, whatever the rule was written for.
 */
const LAYER = new Set(["data-state", "data-side", "aria-hidden", "data-aria-hidden", "inert"]);
function restylesLayer(selector: Part[]) {
  const { parts } = split(selector);
  if (namesOneKind(parts.at(-1) ?? [])) return false;
  return parts.slice(0, -1).some((part) => part.some((p) => p.type === "attribute" && LAYER.has(p.name ?? "")));
}

/**
 * What hangs from <body> beside the page. Asked once about what stands next to it, <body> is marked for good, and from
 * then on whatever is added over the page or taken off it (every menu's focus guard) restyles the whole page.
 */
const OVER = new Set("ac-dialog__scrim ac-dialog ac-details ac-palette__scrim ac-palette ac-mo ac-toasts".split(" "));
const asksNext = (part: Part[]) =>
  part.some(
    (p) =>
      p.kind === "has" && (p.selectors ?? []).some((s) => s[0]?.kind === "scope" && s[1]?.value?.endsWith("sibling")),
  );
function marksBody(selector: Part[]) {
  const { parts, combinators } = split(selector);
  return parts.some(
    (part, i) =>
      part.some((p) => p.type === "class" && OVER.has(p.name ?? "")) &&
      (asksNext(part) || combinators[i - 1]?.endsWith("sibling")),
  );
}

function selectorsOf(css: string, each: (selector: Part[], line: number) => void) {
  transform({
    filename: "sheet.css",
    code: Buffer.from(css),
    errorRecovery: true,
    visitor: {
      Rule: {
        style(rule: { value: { selectors: Part[][]; loc: { line: number } } }) {
          for (const s of rule.value.selectors) each(s, rule.value.loc.line + 1);
        },
      },
    },
  });
}

async function offenders(finds: (selector: Part[]) => string | boolean | null) {
  const found: string[] = [];
  for (const dir of ["apps/web/src", "packages/ui/src"])
    for await (const file of new Glob("**/*.css").scan(join(ROOT, dir)))
      selectorsOf(await Bun.file(join(ROOT, dir, file)).text(), (selector, line) => {
        const why = finds(selector);
        if (why) found.push(`${dir}/${file}:${line} ${why === true ? "" : why}`.trim());
      });
  return found;
}

test("the check tells a rule that restyles everything from its narrow twin", () => {
  const verdicts = (css: string) => {
    const all: (string | null)[] = [];
    selectorsOf(css, (s) => all.push(restylesAll(s)));
    return all;
  };
  expect(verdicts(".chip:has(> .t) > :first-child {top: 0}")).toEqual([":has()"]);
  expect(verdicts(".chip > :first-child:has(~ .t) {top: 0}")).toEqual([null]);
  expect(verdicts(".chip:has(> .t) > .mark {top: 0}")).toEqual([null]);
  expect(verdicts(".faces > * + * {top: 0}")).toEqual(["a sibling with no class"]);
  expect(verdicts(".io b + * {top: 0}")).toEqual(["a sibling with no class"]);
  expect(verdicts(".faces > :where(:not(:first-child)) {top: 0}")).toEqual([null]);
  expect(verdicts(".list > li:first-child > * {top: 0}")).toEqual([":first-child"]);
  expect(verdicts(".list > :first-child > :where([class], span) {top: 0}")).toEqual([":first-child"]);
  expect(verdicts(".list tr:first-child td {top: 0} .list > :first-child > .mark {top: 0}")).toEqual([null, null]);
  expect(verdicts(".md:last-child > :last-child::after {top: 0}")).toEqual([":last-child"]);
});

test("no rule makes every change on a page restyle all it holds: what follows `:has()`, a pseudo-class or a bare sibling names a class, an attribute or a tag", async () => {
  expect(await offenders(restylesAll)).toEqual([]);
});

test("no hover restyles every word, icon or face a page holds: what follows `:hover` names a class of its own", async () => {
  const verdicts: boolean[] = [];
  selectorsOf(
    ".row:hover b {top: 0} .row:hover > .ac-icon {top: 0} .row:hover :is(b, .words) {top: 0} .row:hover .words {top: 0} .row:hover {top: 0} .row b:hover {top: 0}",
    (s) => verdicts.push(hoversAll(s)),
  );
  expect(verdicts).toEqual([true, true, true, false, false, false]);
  expect(await offenders(hoversAll)).toEqual([]);
});

test("no `:has()` reads an inline style: what is hidden or shown says so in an attribute of its own", async () => {
  const verdicts: boolean[] = [];
  selectorsOf(
    '.a:has(> .b[style]) {top: 0} .a:has(~ .b:not([style*="none"])) {top: 0} .a[style*="none"] {top: 0} .a:has(> .b[data-shown]) {top: 0}',
    (s) => verdicts.push(readsStyle(s)),
  );
  expect(verdicts).toEqual([true, true, false, false]);
  expect(await offenders((s) => readsStyle(s))).toEqual([]);
});

test("no sibling rule under a box that holds the page ends in a part any element could be: Firefox would ask it in every box, a conversation's list among them", async () => {
  const verdicts: boolean[] = [];
  selectorsOf(
    ".shell__main .b ~ :last-child:not(:empty) {top: 0} * + * {top: 0} .shell .b + :not(.c) {top: 0} .a > .b + * {top: 0} .shell__main .b + .c {top: 0} .shell__main .b > :last-child {top: 0}",
    (s) => verdicts.push(marksEveryBox(s)),
  );
  expect(verdicts).toEqual([true, true, true, false, false, false]);
  expect(await offenders(marksEveryBox)).toEqual([]);
});

test("a sibling rule whose last part could be anything names the box it is in", async () => {
  const verdicts: boolean[] = [];
  selectorsOf(".text ~ * {top: 0} .row > .text ~ * {top: 0} .text ~ .chip {top: 0} div + div {top: 0}", (s) =>
    verdicts.push(siblingAnywhere(s)),
  );
  expect(verdicts).toEqual([true, false, false, true]);
  expect(await offenders(siblingAnywhere)).toEqual([]);
});

test("no rule under a box that holds the whole page asks it `:has()`: the state is a class or an attribute there, or the asking is done on the part that changes", async () => {
  expect(await offenders(restylesPage)).toEqual([]);
});

test("no rule makes a layer that opens or closes restyle all it holds: what follows its state names a class", async () => {
  const verdicts: boolean[] = [];
  selectorsOf(
    '.row[data-state="off"] > span:last-child {top: 0} .row[data-state="off"] > .words {top: 0} .row[data-state="off"] {top: 0}',
    (s) => verdicts.push(restylesLayer(s)),
  );
  expect(verdicts).toEqual([true, false, false]);
  expect(await offenders(restylesLayer)).toEqual([]);
});

test("no rule asks what hangs from <body> about its neighbours: a class on it says so", async () => {
  const verdicts: boolean[] = [];
  selectorsOf(
    ".ac-dialog__scrim:has(+ .wide) {top: 0} .ac-dialog__scrim + .ac-dialog {top: 0} .ac-dialog:has(> .wide) {top: 0} .ac-dialog__scrim.wide {top: 0}",
    (s) => verdicts.push(marksBody(s)),
  );
  expect(verdicts).toEqual([true, true, false, false]);
  expect(await offenders(marksBody)).toEqual([]);
});

test("in WebKit, no rule goes through the whole page for a thing with no name, nor is tried on all of it", async () => {
  const verdicts = (css: string, check: (selector: Part[]) => boolean) => {
    const all: boolean[] = [];
    selectorsOf(css, (s) => all.push(check(s)));
    return all;
  };
  expect(
    verdicts(
      '.card:not(:has(p)) .wave {top: 0} .row:has([data-state="open"]) > .item > .meta {top: 0} .row:has(> .acts [data-state="open"]) .meta {top: 0} .card:has(p) {top: 0} .card:has(.words) .wave {top: 0}',
      asksPage,
    ),
  ).toEqual([true, true, false, false, false]);
  expect(
    verdicts(
      ":where(.row > :first-child) {top: 0} :where(.row) > :where(:first-child) {top: 0} :where(.a, .b) {top: 0}",
      hidesWay,
    ),
  ).toEqual([true, false, false]);
  expect(await offenders(asksPage)).toEqual([]);
  expect(await offenders(hidesWay)).toEqual([]);
});

/**
 * Counting from the end: every element beside one such a rule was once tried on is worked out again, with all it
 * holds, each time one is added. Tried on a message, a hundred of them were for each new one (`markLatest` says which
 * rows are the last).
 */
const FROM_END = new Set(["nth-last-child", "nth-last-of-type", "last-of-type", "only-of-type"]);
const countsRows = (selector: Part[]) =>
  split(selector).parts.some(
    (part) =>
      part.some((p) => p.type === "pseudo-class" && FROM_END.has(p.kind ?? "")) &&
      (part.some((p) => p.type === "class" && p.name === "ac-msg") ||
        !part.some(
          (p) =>
            ["class", "id", "attribute"].includes(p.type) ||
            (p.type === "type" && !["article", "div", "section", "p"].includes(p.name ?? "")),
        )),
  );

test("no rule counts a conversation's rows from the end", async () => {
  const verdicts: boolean[] = [];
  selectorsOf(
    ".list > .ac-msg:nth-last-of-type(-n + 4) {top: 0} .list > :nth-last-child(2) {top: 0} .card:nth-last-child(2) {top: 0} .list > .ac-msg[data-latest] {top: 0}",
    (s) => verdicts.push(countsRows(s)),
  );
  expect(verdicts).toEqual([true, true, false, false]);
  expect(await offenders(countsRows)).toEqual([]);
});

test("a width that a drag changes at every move is handed no further down than the box it is set on", async () => {
  // Each is an inline style of the one box that reads it: inherited, every element inside is restyled at each move.
  const widths = ["--sidebar-w", "--code-list", "--code-talk"];
  const kept = new Set<string>();
  for await (const file of new Glob("apps/web/src/**/*.css").scan(ROOT))
    for (const [, name] of (await Bun.file(join(ROOT, file)).text()).matchAll(
      /@property\s+(--[\w-]+)\s*\{[^}]*inherits:\s*false/g,
    ))
      kept.add(name ?? "");
  expect(widths.filter((w) => !kept.has(w))).toEqual([]);
});
