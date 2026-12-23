/** The page's side of `ui-walk.ts`: what a person can press, what they see, and pressing it as they would. */
import { writeFileSync } from "node:fs";
import type { openApp } from "./ui-bench-app";

export interface Seen {
  path: string;
  title: string;
  /** What is open over the page: its kind, its name and its words. */
  layers: string[];
  focus: string;
  notices: string[];
  /** Words shown as their keys. */
  keys: string[];
  /** The page's own columns and panels, to tell a page left as it was found. */
  panels: string;
  inert: boolean;
}
export interface Step {
  page: string;
  by: string;
  what: string;
  seen: Seen | null;
  escaped?: Seen;
  back?: Seen;
  noise: string[];
}

export const IN_PAGE = `(() => {
  const words = (s) => (s ?? "").replace(/\\s+/g, " ").trim();
  const LAYERS = '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],[role="tooltip"],[popover]';
  const PRESSED = 'a[href],button,[role="button"],[role="tab"],[role="switch"],[role="checkbox"],[role="combobox"],[role="menuitem"],[role="option"],summary,input,textarea,select,[tabindex="0"]';
  const shown = (e) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true });
  const nameOf = (e) => words(e.getAttribute("aria-label") || (e.getAttribute("aria-labelledby") ?? "").split(" ").map((i) => document.getElementById(i)?.innerText ?? "").join(" ") || e.innerText || e.title || e.placeholder || e.name || "").slice(0, 70);
  const kindOf = (e) => (e.getAttribute("role") || (e.tagName === "A" ? "link" : e.tagName === "INPUT" ? "input " + e.type : e.tagName.toLowerCase()));
  const say = (e) => !e || e === document.body ? "page" : kindOf(e) + " «" + nameOf(e) + "»" + (e.closest(LAYERS) ? " in " + (e.closest(LAYERS).getAttribute("role") ?? "popover") : "");
  const open = () => [...document.querySelectorAll(LAYERS)].filter((e) => shown(e) && e.getClientRects().length > 0 && !e.closest("[inert]") && !(e.hasAttribute("popover") && !e.matches(":popover-open") && !e.getAttribute("role")) && !e.closest("main [role=listbox]:not([data-radix-popper-content-wrapper] *)"));
  const keyed = new Map();
  window.__walk = {
    shown, nameOf, say, open,
    keyed,
    /** What can be pressed now, to tell a page left as it was found (a side folded, another tab chosen). */
    offers: () => [...document.querySelectorAll(PRESSED)].filter((e) => shown(e) && !e.closest("article,time")).map((e) => kindOf(e) + (e.getAttribute("aria-selected") ?? e.getAttribute("aria-pressed") ?? e.getAttribute("aria-current") ?? "") + nameOf(e).replace(/\\d+/g, "")).join("|"),
    controls(each) {
      keyed.clear();
      const seen = new Map();
      const out = [];
      // A page that is a dialog (the app store): what can be pressed is in it.
      const over = open().filter((l) => l.getAttribute("role") !== "tooltip" && !l.closest("main"));
      for (const e of document.querySelectorAll(PRESSED)) {
        if (!shown(e) || e.disabled || e.closest("[inert],[aria-hidden=true]") || (over.length > 0 && !over.some((l) => l.contains(e)))) continue;
        const r = e.getBoundingClientRect();
        if (r.width < 3 || r.height < 3) continue;
        const area = e.closest("nav,aside,header,main,[role=toolbar],[role=region],form,article,section")?.tagName.toLowerCase() ?? "page";
        const group = [kindOf(e), [...e.classList].slice(0, 2).join("."), area, e.closest("li,article,tr,[role=row]") ? "row" : ""].join("|");
        const n = (seen.get(group) ?? 0) + 1;
        seen.set(group, n);
        if (n > each && /row|link/.test(group)) continue;
        if (n > 14) continue;
        const key = kindOf(e) + " «" + nameOf(e) + "» in " + area;
        let k = key;
        for (let i = 2; keyed.has(k); i++) k = key + " #" + i;
        keyed.set(k, e);
        out.push({ key: k, name: nameOf(e) });
      }
      return out;
    },
    /** The control again, on a page that may have been drawn again since. */
    find(key) {
      const e = keyed.get(key);
      if (e?.isConnected && shown(e)) return e;
      const [, kind, name, area, nth] = /^(.*?) «(.*)» in (\\w+)(?: #(\\d+))?$/s.exec(key) ?? [];
      const all = [...document.querySelectorAll(PRESSED)].filter((x) => shown(x) && kindOf(x) === kind && nameOf(x) === name && (x.closest("nav,aside,header,main,[role=toolbar],[role=region],form,article,section")?.tagName.toLowerCase() ?? "page") === area);
      const again = all[(Number(nth) || 1) - 1];
      if (again) keyed.set(key, again);
      return again ?? null;
    },
    /** The first shown element of that kind whose name matches, inside \`where\` (a selector). */
    by(kind, name, where, nth = 0) {
      const like = new RegExp(name, "i");
      const roots = where ? [...document.querySelectorAll(where)].filter(shown) : [document];
      return roots.flatMap((r) => [...r.querySelectorAll(PRESSED + ',[role="gridcell"] button,article,[role="menuitemcheckbox"],[role="menuitemradio"]')]).filter((e) => shown(e) && (kind === "*" || kindOf(e) === kind || e.tagName.toLowerCase() === kind) && like.test(nameOf(e)))[nth] ?? null;
    },
    aim(key) {
      return this.aimAt(this.find(key));
    },
    aimAt(e) {
      if (!e) return null;
      e.scrollIntoView({ block: "nearest", inline: "nearest" });
      const r = e.getBoundingClientRect();
      // Where a person would press it: its middle, or the first place in it that is its own.
      for (const [fx, fy] of [[0.5, 0.5], [0.25, 0.5], [0.75, 0.5], [0.5, 0.2], [0.1, 0.5], [0.9, 0.5]]) {
        const x = r.x + r.width * fx, y = r.y + r.height * fy;
        const hit = document.elementFromPoint(x, y);
        if (hit && (e.contains(hit) || hit.contains(e) || hit.closest("label")?.contains(e))) return { x, y };
      }
      return null;
    },
    look() {
      const layers = open();
      const text = (e) => words(e.innerText).replace(/\\b\\d{1,2}:\\d{2}( ?[AP]M)?\\b/g, "T").replace(/\\b\\d+ ?(ms|s|min|h|KB|MB)\\b/g, "N").slice(0, 600);
      const keys = [];
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const s = walk.currentNode.data.trim();
        if (s.length < 60 && /^[a-z][a-zA-Z0-9]*(\\.[a-zA-Z0-9_]+){1,5}$/.test(s) && !/\\.(com|chat|io|ts|js|md|png|jpg|mp4|pdf|json|csv|txt|org|dev|net|sh)$/.test(s) && walk.currentNode.parentElement?.checkVisibility()) keys.push(s);
      }
      for (const e of document.querySelectorAll("[aria-label],[title],[placeholder]")) for (const a of ["aria-label", "title", "placeholder"]) { const v = e.getAttribute(a); if (v && /^[a-z][a-zA-Z0-9]*(\\.[a-zA-Z][a-zA-Z0-9_]*){1,5}$/.test(v) && !/\\.(com|chat|png|jpg|mp4|pdf|md)$/.test(v)) keys.push(a + "=" + v); }
      return {
        path: location.pathname + location.search,
        title: document.title,
        layers: layers.filter((l) => !layers.some((o) => o !== l && o.contains(l))).map((l) => (l.getAttribute("role") ?? "popover") + " «" + words(l.getAttribute("aria-label") ?? "").slice(0, 60) + "»: " + text(l)),
        focus: say(document.activeElement),
        notices: [...document.querySelectorAll('.ac-toast,[data-toast],.toasts [role=status],.toasts [role=alert]')].filter(shown).map((e) => words(e.innerText).slice(0, 200)),
        keys: [...new Set(keys)],
        panels: [...document.querySelectorAll("aside,[role=complementary],.thread-panel,main")].filter(shown).map((e) => e.className + ":" + (e.getAttribute("aria-label") ?? "")).join(" ; ").slice(0, 400),
        inert: document.querySelector("main")?.closest("[inert]") !== null,
      };
    },
  };
  // Moves of the page a person would wait out, for telling when it is quiet: not a sky that drifts nor a clock's words.
  window.__moved = 0;
  window.__movers = {};
  const still = (n) => (n.nodeType === 1 ? n : n.parentElement)?.closest?.("canvas,svg,time,[aria-hidden=true],.ac-msg__time") != null;
  new MutationObserver((list) => {
    for (const m of list) {
      if (still(m.target)) continue;
      window.__moved = performance.now();
      const what = m.type + " " + (m.attributeName ?? "") + " " + (m.target.className?.toString?.().slice(0, 40) ?? m.target.nodeName);
      window.__movers[what] = (window.__movers[what] ?? 0) + 1;
    }
  }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "data-state", "open", "aria-expanded", "inert"] });
})();`;

type App = Awaited<ReturnType<typeof openApp>>;
const KEYS: Record<string, [string, number, string?]> = {
  Escape: ["Escape", 27],
  Enter: ["Enter", 13, "\r"],
  Tab: ["Tab", 9],
  " ": ["Space", 32, " "],
  ArrowDown: ["ArrowDown", 40],
  ArrowUp: ["ArrowUp", 38],
  ArrowLeft: ["ArrowLeft", 37],
  ArrowRight: ["ArrowRight", 39],
  Home: ["Home", 36],
  End: ["End", 35],
  Delete: ["Delete", 46],
  Backspace: ["Backspace", 8],
  ContextMenu: ["ContextMenu", 93],
  F10: ["F10", 121],
};
export const MOD = { alt: 1, ctrl: 2, meta: 4, shift: 8 };

/** Whatever the page complains of that says nothing about the app. */
const USUAL = /Download the React DevTools|\[vite\]|Autofocus processing|ResizeObserver loop/;

export async function walker(app: App, { touch = false, calm = false } = {}) {
  const { cdp, run, on, site, sessionId } = app;
  let heard: string[] = [];
  let waiting = new Map<string, string>();
  await cdp("Log.enable");
  on("Runtime.consoleAPICalled", (p, s) => {
    const { type, args } = p as { type: string; args: { value?: unknown; description?: string }[] };
    const text = args.map((a) => String(a.value ?? a.description ?? "")).join(" ");
    if (s === sessionId && (type === "error" || type === "warning" || type === "assert") && !USUAL.test(text))
      heard.push(`console.${type}: ${text.split("\n").slice(0, 3).join(" ")}`);
  });
  on("Runtime.exceptionThrown", (p, s) => {
    const { exceptionDetails: d } = p as { exceptionDetails: { text: string; exception?: { description?: string } } };
    if (s === sessionId)
      heard.push(`exception: ${(d.exception?.description ?? d.text).split("\n").slice(0, 3).join(" ")}`);
  });
  const short = (url: string) =>
    url
      .replace(site, "")
      .replaceAll(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "#")
      .split("?")[0] ?? url;
  on("Network.requestWillBeSent", (p, s) => {
    const { requestId, request } = p as { requestId: string; request: { url: string; method: string } };
    if (s === sessionId && request.url.startsWith(site))
      waiting.set(requestId, `${request.method} ${short(request.url)}`);
  });
  on("Network.responseReceived", (p) => {
    const { requestId, response } = p as { requestId: string; response: { status: number; url: string } };
    const asked = waiting.get(requestId);
    waiting.delete(requestId);
    if (asked && response.status >= 400) heard.push(`${response.status} ${asked}`);
  });
  on("Network.loadingFailed", (p) => {
    const { requestId, errorText, canceled } = p as { requestId: string; errorText: string; canceled?: boolean };
    const asked = waiting.get(requestId);
    waiting.delete(requestId);
    if (asked && !canceled && errorText !== "net::ERR_ABORTED") heard.push(`failed ${asked}: ${errorText}`);
  });
  // For a walk that presses thousands of things: nothing glides nor drifts, so what a press left is there at once.
  if (calm)
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  if (touch) {
    await cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  }

  /** The page still for `quiet` ms with nothing asked, or `limit` gone. */
  const settle = async (quiet = calm ? 330 : 250, limit = 5_000) => {
    const from = Date.now();
    await Bun.sleep(60);
    while (Date.now() - from < limit) {
      const [still, leaving] = await run<[number, boolean]>(
        `[performance.now() - window.__moved, [...document.querySelectorAll('[role=dialog][data-state=closed],[role=alertdialog][data-state=closed],[role=menu][data-state=closed]')].some((e) => e.checkVisibility())]`,
      ).catch((): [number, boolean] => [0, false]);
      // What closes covers the page until it has gone.
      if (leaving && Date.now() - from < 1_500) {
        await Bun.sleep(40);
        continue;
      }
      if (still > quiet && waiting.size === 0) return;
      if (still > quiet * 5) return;
      await Bun.sleep(40);
    }
  };
  const key = async (name: string, modifiers = 0) => {
    const [code, vk, text] = KEYS[name] ?? [
      `Key${name.toUpperCase()}`,
      name.toUpperCase().charCodeAt(0),
      modifiers & 7 ? undefined : name,
    ];
    await cdp("Input.dispatchKeyEvent", {
      type: text ? "keyDown" : "rawKeyDown",
      key: name,
      code,
      windowsVirtualKeyCode: vk,
      modifiers,
      ...(text ? { text } : {}),
    });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: name, code, windowsVirtualKeyCode: vk, modifiers });
  };
  const mouse = (type: string, x: number, y: number, more: object = {}) =>
    cdp("Input.dispatchMouseEvent", { type, x, y, button: "none", ...more });
  const click = async (x: number, y: number, button: "left" | "right" = "left", clickCount = 1) => {
    await mouse("mouseMoved", x, y);
    await mouse("mousePressed", x, y, { button, clickCount, buttons: button === "left" ? 1 : 2 });
    await mouse("mouseReleased", x, y, { button, clickCount });
  };
  const tap = async (x: number, y: number, hold = 40) => {
    await cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await Bun.sleep(hold);
    await cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const aim = (what: string) => run<{ x: number; y: number } | null>(`window.__walk.aim(${JSON.stringify(what)})`);
  const look = () => run<Seen>("window.__walk.look()");
  /** Where to press what an expression names. Waits for it, up to `limit`. */
  const spot = async (expression: string, limit = 3_000) => {
    const from = Date.now();
    for (;;) {
      const at = await run<{ x: number; y: number } | null>(`window.__walk.aimAt(${expression})`).catch(() => null);
      if (at || Date.now() - from > limit) return at;
      await Bun.sleep(40);
    }
  };
  /** The address opened as if typed: the page and its code as a visit starts. */
  const load = async (path: string) => {
    waiting = new Map();
    await run("window.__left = true").catch(() => {});
    await cdp("Page.navigate", { url: site + path });
    for (let i = 0; i < 200; i++) {
      if (
        await run<boolean>(
          "!window.__left && Boolean(window.__walk) && document.querySelector('main,[role=main],form,h1') !== null",
        ).catch(() => false)
      )
        break;
      await Bun.sleep(50);
    }
    await settle(350, 3_500);
    if (!touch) await mouse("mouseMoved", 720, 3);
  };
  return {
    run,
    settle,
    key,
    mouse,
    spot,
    click,
    tap,
    aim,
    look,
    load,
    controls: (each: number) => run<{ key: string; name: string }[]>(`window.__walk.controls(${each})`),
    act: async (by: string, what: string) => {
      const at = await aim(what);
      if (!at) throw new Error("out of reach");
      if (by === "mouse") return click(at.x, at.y);
      if (by === "right") return click(at.x, at.y, "right");
      if (by === "touch") return tap(at.x, at.y);
      if (by === "hold") return tap(at.x, at.y, 700);
      if (by === "hover") {
        await mouse("mouseMoved", at.x, at.y);
        return Bun.sleep(900);
      }
      // With the keyboard: where it is, as Tab would bring it, then the key.
      await key("Tab");
      await run(`window.__walk.find(${JSON.stringify(what)})?.focus({ focusVisible: true })`);
      await key(by === "space" ? " " : "Enter");
    },
    noise: () => {
      const said = [...new Set(heard)];
      heard = [];
      return said;
    },
    picture: async (file: string) => {
      const { data } = await cdp<{ data: string }>("Page.captureScreenshot", { format: "png" });
      writeFileSync(file, Buffer.from(data, "base64"));
    },
  };
}

/** What two walks left otherwise, step by step. */
export function compare(before: Step[], after: Step[]) {
  const id = (s: Step) => `${s.page} · ${s.by} ${s.what}`;
  const was = new Map(before.map((s) => [id(s), s]));
  const now = new Map(after.map((s) => [id(s), s]));
  const gone = [...was.keys()].filter((k) => !now.has(k));
  const added = [...now.keys()].filter((k) => !was.has(k));
  let same = 0;
  const lines: string[] = [];
  const plain = (s?: Seen | null) =>
    s && {
      path: s.path.replaceAll(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "#"),
      layers: s.layers,
      focus: s.focus,
      notices: s.notices,
      keys: s.keys,
      inert: s.inert,
    };
  for (const [k, a] of was) {
    const b = now.get(k);
    if (!b) continue;
    const said: string[] = [];
    for (const when of ["seen", "escaped", "back"] as const) {
      const [x, y] = [plain(a[when]), plain(b[when])];
      if (!x && !y) continue;
      if (!x || !y) {
        said.push(`  ${when}: ${x ? "was, isn't" : "wasn't, is"}`);
        continue;
      }
      for (const f of ["path", "layers", "focus", "notices", "keys", "inert"] as const)
        if (JSON.stringify(x[f]) !== JSON.stringify(y[f]))
          said.push(
            `  ${when}.${f}\n    - ${JSON.stringify(x[f]).slice(0, 420)}\n    + ${JSON.stringify(y[f]).slice(0, 420)}`,
          );
    }
    const noise = b.noise.filter((n) => !a.noise.includes(n));
    if (noise.length) said.push(`  new noise: ${noise.join(" | ").slice(0, 400)}`);
    if (said.length) lines.push(`${k}\n${said.join("\n")}`);
    else same++;
  }
  console.log(
    `\n== compared: ${same} the same, ${lines.length} otherwise, ${gone.length} only before, ${added.length} only now`,
  );
  for (const l of lines) console.log(l);
  if (gone.length) console.log(`only before:\n  ${gone.slice(0, 60).join("\n  ")}`);
  if (added.length) console.log(`only now:\n  ${added.slice(0, 60).join("\n  ")}`);
}
