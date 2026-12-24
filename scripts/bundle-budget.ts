/**
 * The web app's weight before its first screen, against a budget: CI fails when a change makes the first load heavier
 * than it allows (a page's code pulled into the start, a big library imported where a lazy one was). Sizes are gzip,
 * as a browser downloads them. `bun scripts/bundle-budget.ts [dist]`; raise a number here only on purpose.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, gunzipSync } from "node:zlib";
import { SHIPPED_LOCALES } from "../packages/i18n/src/locale";

/** KiB, gzip. */
export const BUDGET = {
  /**
   * index.html itself, Brotli: with its headers it has to fit what a server sends before it waits for the browser (ten
   * packets, some 14 KB), or everything it asks for comes a round trip later. Most of it is its map of the build's files
   * (apps/web/vite-import-map.ts), some 25 bytes for each.
   */
  page: 13.5,
  /**
   * The entry and every chunk index.html preloads with it: what runs before anything shows (785: an agent's face no
   * longer imports the sky's module, which imports the face, so the bundler splits the sky's code into chunks of its
   * own; the same code in more files, ADR 0084 §26; 786: the English words of an agent's tool servers, ADR 0032; 788:
   * the kit's one dialog frame with its "Discard changes?" line, and the kit's words in the person's language; 790:
   * the English words of the voice setup's choices, rebuilt with one way per option; 794: with the web's own settings
   * row gone, Notifications no longer shares a chunk with the web push code the shell loads, so the bundler splits that
   * code, the outside chat app's row and its QR code into chunks of their own, some preloaded; 796: the card an agent's
   * question for the person's location or a choice shows in the chat). EducUp fork: 806. Before the 2026-12-13 upstream sync
   * `next` measured 789 and upstream (22de9cb170) 788; the merged tree measures 803. 807: Settings › Channels (ADR 0309),
   * which `next` met at 805.9 and takes to 807.3: the routes' preload lists name the shared chunks the bundler splits for
   * its section, and the sidebar's state keeps a channel's asks for it. 808: one sidebar panel (ADR 0310), which `next`
   * met at 807.4 and takes to 807.8: Agentes as a tool and a missing tool back in its default place, in the shared
   * client code the shell loads (the panel itself is in the sidebar's own chunk). 812: headroom the owner chose on
   * 2026-12-15 so small fork features stop failing on fractions of a KiB; `next` measures 807.8 at this raise.
   * 690: the start in a dozen files, each kit's door open only as far as the start looks through it, measures 653 from
   * 763. The engines of live files no longer come with it.
   */
  startJs: 690,
  /**
   * The stylesheets index.html loads (119: the widgets' six kinds and their agent's foot, ADR 0135; 120: the dark
   * fields' soft rim, its top highlight and short shadow, shared by every field, search, filter and the composer).
   */
  startCss: 120,
  /**
   * Any one script of the app, a page's or a library's (not the diagram frame's own files). The biggest is the
   * conversation's page (237 upstream, whose build groups its modules by hand; ours keeps the 250 it had).
   */
  chunk: 250,
  /**
   * The build's other pages, each with its scripts: small ones, opened on their own, that share the app's libraries. A
   * file they share with the app that holds more than they need brings them the rest of it (a drive's public page went
   * from 185 to 770 as the app's start became a few files, before what they share stood apart; 203 since, and the
   * screen and the terminal 265 from 247; 273 and 272 since coming back to a conversation also reads the reactions,
   * readers and edits missed while away, in the client's code they share).
   */
  pages: { "public-drive.html": 210, "screen.html": 275, "terminal.html": 275 },
  /** One shipped language's words, loaded alongside the app. Mobile-only labels live in the phone catalog. */
  locale: 328,
} as const;

const kib = (bytes: number) => Math.round(bytes / 1024);
// compress-dist.ts produces the gzip served by the app. Check its contents
// before counting it, so a stale asset can never hide growth in a changed script.
function gzip(file: string) {
  const source = readFileSync(file);
  const path = `${file}.gz`;
  if (!existsSync(path)) return Bun.gzipSync(source).byteLength;
  const compressed = readFileSync(path);
  if (!gunzipSync(compressed).equals(source)) throw new Error(`Stale gzip asset: ${path}`);
  return compressed.byteLength;
}

export function weigh(dist: string) {
  const html = readFileSync(join(dist, "index.html"), "utf8");
  const scriptsOf = (page: string) => [
    ...page.matchAll(/<(?:script[^>]+src|link[^>]+rel="modulepreload"[^>]+href)="\/(assets\/[^"]+\.js)"/g),
  ];
  const styles = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="\/(assets\/[^"]+\.css)"/g)];
  const all = readdirSync(join(dist, "assets")).filter((f) => f.endsWith(".js"));
  const sizes = new Map(all.map((f) => [f, gzip(join(dist, "assets", f))]));
  const locale = new RegExp(`^(${SHIPPED_LOCALES.join("|")})-[\\w-]+\\.js$`);
  const biggest = (filter: (f: string) => boolean) =>
    [...sizes].filter(([f]) => filter(f)).reduce((a, b) => (b[1] > a[1] ? b : a), ["", 0] as [string, number]);
  const weight = (page: string) =>
    kib(scriptsOf(page).reduce((s, m) => s + (sizes.get((m[1] ?? "").slice(7)) ?? 0), 0));
  return {
    page: Math.round((brotliCompressSync(html).byteLength / 1024) * 10) / 10,
    startJs: weight(html),
    pages: Object.keys(BUDGET.pages).flatMap((name) => {
      const file = join(dist, name);
      return existsSync(file) ? [[name, weight(readFileSync(file, "utf8"))] as const] : [];
    }),
    startCss: kib(styles.reduce((s, m) => s + gzip(join(dist, m[1] ?? "")), 0)),
    // Mermaid's two files run only in the diagram's sandboxed frame (apps/web/src/lib/mermaid.ts).
    chunk: biggest((f) => !locale.test(f) && !/^mermaid(\.min|-frame)-/.test(f)),
    locale: biggest((f) => locale.test(f)),
  };
}

/**
 * The scripts that import each other in a ring: the first to run finds the others' values missing, and the page breaks.
 * Grouping modules by hand can make one (apps/web/vite-workspace-chunks.ts).
 */
export function rings(dist: string): string[] {
  const js = new Bun.Transpiler({ loader: "js" });
  const imports = new Map(
    readdirSync(join(dist, "assets"))
      .filter((f) => f.endsWith(".js"))
      .map((f) => {
        const found = js.scanImports(readFileSync(join(dist, "assets", f), "utf8"));
        return [f, found.filter((i) => i.kind === "import-statement").map((i) => i.path.replace("./", ""))];
      }),
  );
  return [...imports.keys()].filter((file) => {
    const reached = new Set(imports.get(file));
    for (const f of reached) for (const dep of imports.get(f) ?? []) reached.add(dep);
    return reached.has(file);
  });
}

if (import.meta.main) {
  const dist = process.argv[2] ?? "apps/web/dist";
  const w = weigh(dist);
  const rows: [string, number, number, string, string?][] = [
    ["index.html", w.page, BUDGET.page, "", "Brotli"],
    ["start JS", w.startJs, BUDGET.startJs, ""],
    ["start CSS", w.startCss, BUDGET.startCss, ""],
    ...w.pages.map(([name, size]): [string, number, number, string] => [
      name,
      size,
      BUDGET.pages[name as keyof typeof BUDGET.pages],
      "",
    ]),
    ["biggest chunk", kib(w.chunk[1]), BUDGET.chunk, w.chunk[0]],
    ["biggest locale", kib(w.locale[1]), BUDGET.locale, w.locale[0]],
  ];
  let over = false;
  for (const [name, size, budget, file, coding = "gzip"] of rows) {
    const bad = size > budget;
    over ||= bad;
    console.log(`${bad ? "OVER" : "ok  "} ${name}: ${size} KiB ${coding} (budget ${budget})${file ? ` ${file}` : ""}`);
  }
  if (over) {
    console.error("The web app's first load is over its budget (scripts/bundle-budget.ts).");
    process.exit(1);
  }
  const ring = rings(dist);
  if (ring.length > 0) {
    console.error(`Scripts that import each other in a ring: ${ring.join(", ")}`);
    process.exit(1);
  }
}
