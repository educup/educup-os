import { BoundedMap } from "./bounded-map";

/** What of a box's style decides how wide its words are. */
const TYPE = [
  "fontFamily",
  "fontSize",
  "fontStyle",
  "fontWeight",
  "fontStretch",
  "fontSizeAdjust",
  "fontFeatureSettings",
  "fontVariationSettings",
  "fontKerning",
  "letterSpacing",
  "wordSpacing",
  "textTransform",
  "textRendering",
] as const satisfies readonly (keyof CSSStyleDeclaration)[];

/** Widths known, by the words and their type: only those measured with every font in. */
const widths = new BoundedMap<string, number>(200);
let host: HTMLElement | null = null;
let listening: FontFaceSet | null = null;

/**
 * The box the words are measured in. A new child of the page's root has the browser style the whole page again: the app
 * makes it before it draws anything (`main.tsx`), and one gone or never made is made here.
 */
export function wordsBox(): HTMLElement {
  if (host?.ownerDocument === document && host.isConnected) return host;
  host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.style.cssText =
    "position:fixed;top:0;left:0;width:0;height:0;contain:strict;visibility:hidden;pointer-events:none";
  host.attachShadow({ mode: "open" });
  // Beside the body, not in it: nothing that counts or hides the body's children meets it.
  document.documentElement.append(host);
  return host;
}

/**
 * How wide `words` are on one line in the type of `style`, laid out by the browser. A canvas can't stand in for it: it
 * knows neither the app's font-size-adjust nor its font features, so it measured them narrower than a box draws them.
 * Measured once per words and type, in a box of its own out of the page's tree (a shadow root, contained): the page
 * around it is neither styled nor laid out again for it, whatever `:has()` rules it has.
 */
export function wordsWidth(words: string, style: CSSStyleDeclaration): number {
  const fonts = document.fonts as FontFaceSet | undefined;
  if (fonts && listening !== fonts) {
    listening = fonts;
    // A face that comes later can change what was measured with another.
    fonts.addEventListener?.("loadingdone", () => widths.clear());
  }
  const key = [words, document.documentElement.lang, ...TYPE.map((name) => style[name])].join("\n");
  const known = widths.get(key);
  if (known !== undefined) return known;
  const box = wordsBox();
  const probe = document.createElement("span");
  probe.textContent = words;
  Object.assign(probe.style, { position: "absolute", whiteSpace: "pre" });
  for (const name of TYPE) if (style[name]) probe.style[name] = style[name];
  box.shadowRoot?.append(probe);
  const { width } = probe.getBoundingClientRect();
  probe.remove();
  // Laid out, the words asked for their font: one still on its way isn't what they will be drawn in.
  if (fonts?.status === "loaded") widths.set(key, width);
  return width;
}
