import type { Plugin } from "vite";

/*
 * A browser files each rule under a class, an attribute or a tag its last part names, and tries on an element only the
 * rules filed under what it has. A last part that is a list (`.row > :is(.icon, .chip)`) can't be filed under one
 * name, so the rule is tried on every element of every page. We write such lists because they read well, and the build
 * writes some of its own; here each becomes one selector per member, which match the same elements with the same weight.
 *
 * WebKit files nothing by a list at all, not even a list of one, and pays most for one with nothing before it, so a
 * member stands on its own wherever its weight allows.
 *
 * It works on the sheets as built, after the minifier, which would write some of the lists again. Whatever it can't
 * read whole, or can't prove the same, stays as it was.
 */

type Weight = [ids: number, classes: number, tags: number];
interface Simple {
  text: string;
  /** What a browser files a rule under: `.class`, `#id`, `[attribute]`, a tag. `list`: `:is()` or `:where()`. */
  kind: "name" | "tag" | "any" | "list" | "pseudo" | "element";
  weight: Weight;
  members?: string[];
}

const zero: Weight = [0, 0, 0];
const heavier = (a: Weight, b: Weight) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const heaviest = (list: Weight[]) => list.reduce((top, w) => (heavier(w, top) > 0 ? w : top), zero);

/** Where the string, the escape, the comment or the bracket that starts at `i` ends (the index after it); else `i + 1`. */
function past(css: string, i: number): number {
  const c = css[i];
  if (c === "\\") return i + 2;
  if (c === "/" && css[i + 1] === "*") {
    const end = css.indexOf("*/", i + 2);
    return end < 0 ? css.length : end + 2;
  }
  if (c === '"' || c === "'") {
    for (let j = i + 1; j < css.length; j++) {
      if (css[j] === "\\") j++;
      else if (css[j] === c) return j + 1;
    }
    return css.length;
  }
  const close = c === "(" ? ")" : c === "[" ? "]" : c === "{" ? "}" : "";
  if (!close) return i + 1;
  let j = i + 1;
  while (j < css.length && css[j] !== close) j = past(css, j);
  return j + 1;
}

/** `text` cut at each `mark` that stands outside strings and brackets. */
function cut(text: string, mark: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (let i = 0; i < text.length; i = past(text, i))
    if (text[i] === mark) {
      out.push(text.slice(from, i));
      from = i + 1;
    }
  return [...out, text.slice(from)].map((s) => s.trim());
}

const NAME = /^(?:[\w-]|[^\0-\x7f]|\\[0-9a-f]{1,6}\s?|\\[^0-9a-f\n])+/i;
/** The pseudo-classes that take selectors, and the plain ones: any other leaves its selector as written. */
const TAKES_LIST = new Set(["is", "where", "not", "has"]);
const PLAIN = new Set(
  (
    "root hover active focus focus-within focus-visible visited link any-link target enabled disabled checked " +
    "indeterminate default required optional valid invalid read-only read-write placeholder-shown first-child " +
    "last-child only-child first-of-type last-of-type only-of-type empty fullscreen open"
  ).split(" "),
);
/** Pseudo-elements the minifier writes with one colon. */
const SHORT = new Set(["before", "after", "first-line", "first-letter"]);
const NTH = new Set(["nth-child", "nth-last-child", "nth-of-type", "nth-last-of-type"]);
/** Selectors every browser we build for reads: a list drops a member it can't read, a rule drops whole. */
const OLDER = /:has\(|:open\b/;

/** One part of a selector (`a.b:hover`) in its simple selectors, or null when it holds something unknown. */
function simples(part: string): Simple[] | null {
  const out: Simple[] = [];
  let i = 0;
  while (i < part.length) {
    const c = part[i] as string;
    const from = i;
    if (c === "*") {
      out.push({ text: c, kind: "any", weight: zero });
      i++;
      continue;
    }
    if (c === "[") {
      i = past(part, i);
      out.push({ text: part.slice(from, i), kind: "name", weight: [0, 1, 0] });
      continue;
    }
    const double = part.startsWith("::", i);
    i += double ? 2 : c === "." || c === "#" || c === ":" ? 1 : 0;
    const name = NAME.exec(part.slice(i))?.[0];
    if (!name) return null;
    const element = double || (c === ":" && SHORT.has(name));
    i += name.length;
    if (c === "." || c === "#")
      out.push({ text: part.slice(from, i), kind: "name", weight: c === "." ? [0, 1, 0] : [1, 0, 0] });
    else if (c !== ":") out.push({ text: name, kind: "tag", weight: [0, 0, 1] });
    else {
      const args = part[i] === "(" ? part.slice(i + 1, past(part, i) - 1) : null;
      if (args !== null) i = past(part, i);
      const text = part.slice(from, i);
      if (element) out.push({ text, kind: "element", weight: [0, 0, 1] });
      else if (args !== null && TAKES_LIST.has(name)) {
        const members = cut(args, ",");
        const weights = members.map((m) => weigh(name === "has" ? m.replace(/^[>+~]\s*/, "") : m));
        if (weights.some((w) => !w)) return null;
        const list = name === "is" || name === "where";
        const weight = name === "where" ? zero : heaviest(weights as Weight[]);
        out.push(list ? { text, kind: "list", weight, members } : { text, kind: "pseudo", weight });
      } else if (args === null ? PLAIN.has(name) : NTH.has(name) && !/\bof\b/.test(args))
        out.push({ text, kind: "pseudo", weight: [0, 1, 0] });
      else return null;
    }
    // A pseudo-element ends what a class or a state may follow it on in ways of its own.
    if (element && i < part.length) return null;
  }
  return out;
}

/** A selector's last part and what stands before it, its combinator included; null when it can't be read. */
function lastPart(selector: string): { before: string; parts: string[]; last: string } | null {
  const parts: string[] = [];
  let from = 0;
  let start = 0;
  for (let i = 0; i < selector.length; ) {
    const c = selector[i] as string;
    if ("&|,{}@".includes(c)) return null;
    if (/[\s>+~]/.test(c)) {
      let j = i;
      while (/[\s>+~]/.test(selector[j] ?? "")) j++;
      if (i === start || j === selector.length) return null;
      parts.push(selector.slice(from, i));
      from = j;
      start = j;
      i = j;
    } else i = past(selector, i);
  }
  const last = selector.slice(from);
  return last ? { before: selector.slice(0, from), parts, last } : null;
}

/** A selector's weight in the cascade, or null when it can't be told. */
export function weigh(selector: string): Weight | null {
  const s = lastPart(selector);
  if (!s) return null;
  const sum: Weight = [0, 0, 0];
  for (const part of [...s.parts, s.last]) {
    const found = simples(part);
    if (!found) return null;
    for (const { weight } of found) for (const k of [0, 1, 2] as const) sum[k] += weight[k];
  }
  return sum;
}

/** Whether a browser can file a rule by this last part. A list of one is filed by its member. */
const filed = (part: Simple[]): boolean =>
  part.some((s) => s.kind === "name" || s.kind === "tag" || (s.members?.length === 1 && filedBy(s.members[0] ?? "")));
function filedBy(selector: string): boolean {
  const s = lastPart(selector);
  const part = s && simples(s.last);
  return Boolean(part && filed(part));
}

/** What adds weight and rules nothing out: no element has a class, an id or a tag of this name. */
const ballast = (w: Weight) => ":not(#_)".repeat(w[0]) + ":not(._)".repeat(w[1]) + ":not(_)".repeat(w[2]);

/** One selector as the ones a browser can file: itself, when it already can or nothing here can help. */
export function splitLists(selector: string): string[] {
  const s = lastPart(selector);
  const part = s && simples(s.last);
  if (!s || !part || filed(part) || !weigh(selector)) return [selector];
  const list = part.find((p) => p.kind === "list" && (p.members?.length ?? 0) > 1 && p.members?.some(filedBy));
  if (!list?.members) return [selector];
  const rest = part.filter((p) => p !== list && p.kind !== "any" && p.kind !== "element");
  const states = rest.map((p) => p.text).join("");
  const element = part.find((p) => p.kind === "element")?.text ?? "";
  return list.members.flatMap((member) => {
    const own = weigh(member) as Weight;
    const missing = list.weight.map((n, k) => n - (own[k] ?? 0)) as Weight;
    // Written in the list's place where its weight can be made up to the list's and it reads the same there: alone, or
    // a part of its own. Else (`:where()`, a member with a tag under one with a class) it stays the only member of a
    // list. A member that is a list itself is split in turn.
    const simple = !/[\s>+~]/.test(member.replace(/\([\s\S]*\)|\[[^\]]*\]/g, ""));
    const bare = missing.every((n) => n >= 0) && !list.text.startsWith(":where") && !member.startsWith("*");
    if (bare && (simple || !s.before)) return splitLists(s.before + member + ballast(missing) + states + element);
    const same = !list.text.startsWith(":where") && heavier(own, list.weight) === 0;
    const weight = list.text.startsWith(":where") || same ? zero : list.weight;
    return `${s.before}${same ? ":is" : ":where"}(${member})${ballast(weight)}${states}${element}`;
  });
}

/** The at-rules whose blocks hold rules. In any other (`@keyframes`, `@font-face`, `@scope`) nothing is touched. */
const HOLDS_RULES = /^@(?:media|supports|layer|container)\b/i;

/** A sheet with each rule's lists split (`splitLists`). Every rule keeps its place and its declarations. */
export function splitSheetLists(css: string): string {
  let out = "";
  let from = 0;
  for (let i = 0; i < css.length; ) {
    const c = css[i];
    if (c === ";" || c === "}") {
      out += css.slice(from, i + 1);
      from = ++i;
    } else if (c === "{") {
      const head = css.slice(from, i);
      const end = past(css, i);
      const body = css.slice(i + 1, end - 1);
      const rule = head.replace(/\/\*[\s\S]*?\*\//g, "").trim();
      if (rule.startsWith("@")) out += `${head}{${HOLDS_RULES.test(rule) ? splitSheetLists(body) : body}}`;
      // Rules nested in this one read its selector (`&`): it stays.
      else if (bare(body).includes("{")) out += css.slice(from, end);
      else {
        const selectors = cut(rule, ",");
        const split = selectors.map((s) => [...new Set(splitLists(s))]);
        // Out of its list, a selector an older browser can't read would take the whole rule with it: a rule of its own.
        const kept = split.flatMap((s) => (s.length > 1 ? s.filter((one) => !OLDER.test(one)) : s));
        const apart = split.flatMap((s) => (s.length > 1 ? s.filter((one) => OLDER.test(one)) : []));
        if (split.every((s) => s.length === 1)) out += css.slice(from, end);
        else for (const list of [kept, apart]) if (list.length) out += `${[...new Set(list)].join(",")}{${body}}`;
      }
      from = i = end;
    } else i = past(css, i);
  }
  return out + css.slice(from);
}
/** Declarations without their strings and brackets. */
function bare(body: string): string {
  let out = "";
  for (let i = 0; i < body.length; ) {
    const next = past(body, i);
    if (next === i + 1 || body[i] === "{") out += body[i];
    i = next;
  }
  return out;
}

/** The app's build with every sheet's lists split. Development serves them as written. */
export function splitCssLists(): Plugin {
  return {
    name: "agentes:split-css-lists",
    apply: "build",
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        for (const file of Object.values(bundle))
          if (file.type === "asset" && file.fileName.endsWith(".css"))
            file.source = splitSheetLists(
              typeof file.source === "string" ? file.source : new TextDecoder().decode(file.source),
            );
      },
    },
  };
}
