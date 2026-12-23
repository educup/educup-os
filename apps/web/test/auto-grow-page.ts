import { writeFileSync } from "node:fs";
import { join } from "node:path";

const ui = (path: string) => JSON.stringify(join(import.meta.dir, "../../../packages/ui/src", path));

/** Every kind of box that grows, each with a twin of the same styles: the twin is measured anew each time. */
const ENTRY = `
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { useAutoGrow } from ${ui("components/Field.tsx")};
import ${ui("styles/index.css")};

const LINE = "Heads up: the runner image changed, so merge main and push again if your branch fails on setup.";
const TEXTS = {
  empty: "",
  short: "On it",
  line: LINE,
  "one long word": "pneumonoultramicroscopicsilicovolcanoconiosis".repeat(4),
  "its own lines": "One\\n\\nTwo\\n" + LINE,
  "past its most": Array(14).fill(LINE).join(" "),
};
const PLACEHOLDER = "Message #general in a workspace with a rather long name · use @ to call an agent";
const set = {};

function Box({ kind, name }) {
  const [value, setValue] = useState(TEXTS[name]);
  set[kind + ": " + name] = setValue;
  const ref = useRef(null);
  useAutoGrow(ref, value);
  const area = (more) => (
    <textarea {...more} rows={kind === "field" ? 3 : 1} placeholder={PLACEHOLDER} readOnly value={value}
      className={kind === "composer" ? undefined : "ac-input ac-input--grow"} />
  );
  const around = (what) => kind === "composer"
    ? <div className="ac-composer"><div className="ac-composer__row"><div className="ac-composer__text">{what}</div></div></div>
    : <div>{what}</div>;
  return <div data-pair={kind + ": " + name}>{around(area({ ref }))}{around(area({ "data-twin": "" }))}</div>;
}

const room = document.getElementById("room");
room.style.width = "640px";
flushSync(() => createRoot(room).render(["composer", "field"].flatMap((kind) =>
  Object.keys(TEXTS).map((name) => <Box key={kind + name} kind={kind} name={name} />))));

const frame = () => new Promise((ok) => requestAnimationFrame(() => setTimeout(ok)));
const pairs = () => [...document.querySelectorAll("[data-pair]")].map((pair) => {
  const [box, twin] = pair.querySelectorAll("textarea");
  return { name: pair.dataset.pair, box, twin };
});
const anew = (el) => {
  const border = el.offsetHeight - el.clientHeight;
  el.style.height = "auto";
  el.style.height = el.scrollHeight + border + "px";
  return el.offsetHeight;
};
const glide = function* () {
  for (let width = 640; width > 180; width -= 23) yield width;
  for (let width = 180.4; width < 640; width += 17.3) yield width;
};
Object.assign(window, {
  /** Where a box and its twin are not as tall. */
  async differ() {
    await document.fonts.ready;
    const wrong = [];
    const look = (when) => {
      for (const { name, box, twin } of pairs()) {
        const [is, must] = [box.offsetHeight, anew(twin)];
        if (is !== must) wrong.push(name + " " + when + ": " + is + ", not " + must);
      }
    };
    let step = 0;
    for (const width of glide()) {
      room.style.width = width + "px";
      // Now and then the text changes in the same frame as the width: more at its end, then what it was.
      const typed = step % 7 === 3, back = step % 7 === 5;
      if (typed || back) flushSync(() => { for (const [name, to] of Object.entries(set)) to(TEXTS[name.split(": ")[1]] + (typed ? " and " + LINE : "")); });
      await frame();
      look("at " + width);
      step++;
    }
    document.body.style.fontSize = "18px";
    document.documentElement.style.setProperty("zoom", "1.1");
    room.style.width = "410px";
    await frame();
    look("zoomed");
    document.body.style.fontSize = "";
    document.documentElement.style.removeProperty("zoom");
    room.style.width = "640px";
    await frame();
    for (const [name, to] of Object.entries(set)) flushSync(() => to(TEXTS[name.split(": ")[1]]));
    await frame();
    look("at rest");
    return wrong;
  },
  /**
   * Each box written in and emptied, a few times and at two widths: where it is not as tall as its twin, and which had
   * to be laid out to know its height the second time.
   */
  async emptied() {
    const wrong = [], asked = new Set();
    const all = (text) => flushSync(() => { for (const to of Object.values(set)) to(text); });
    for (const width of [640, 300]) {
      room.style.width = width + "px";
      await frame();
      for (let times = 0; times < 3; times++) {
        for (const text of ["On it", LINE + " " + LINE]) {
          all(text);
          await frame();
          if (times > 0)
            for (const { name, box } of pairs())
              Object.defineProperty(box, "scrollHeight", { configurable: true, get() { asked.add(name); delete box.scrollHeight; return box.scrollHeight; } });
          all("");
          for (const { box } of pairs()) delete box.scrollHeight;
          for (const { name, box, twin } of pairs()) {
            const [is, must] = [box.offsetHeight, anew(twin)];
            if (is !== must) wrong.push(name + " emptied at " + width + ": " + is + ", not " + must);
          }
        }
      }
    }
    for (const [name, to] of Object.entries(set)) flushSync(() => to(TEXTS[name.split(": ")[1]]));
    room.style.width = "640px";
    await frame();
    return { wrong, asked: [...asked] };
  },
  /** The composers whose own style a glide wrote to, of the one whose words fit on one line all along and of the rest. */
  async touched() {
    const found = { still: new Set(), moved: new Set() };
    const boxes = pairs().filter(({ name }) => name.startsWith("composer"));
    const watch = new MutationObserver((records) => {
      for (const { target } of records) {
        const { name } = boxes.find(({ box }) => box === target) ?? {};
        if (name) found[name.endsWith("short") ? "still" : "moved"].add(name);
      }
    });
    for (const { box } of boxes) watch.observe(box, { attributes: true, attributeFilter: ["style"] });
    for (const width of glide()) {
      room.style.width = Math.max(width, 420) + "px";
      await frame();
    }
    watch.disconnect();
    return { still: [...found.still], moved: [...found.moved] };
  },
});
document.documentElement.dataset.ready = "";
`;

/** Writes the page into `work` and answers its path: opened by a file address, in any browser. */
export async function autoGrowPage(work: string): Promise<string> {
  // Beside the app's own files, so its packages are found.
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "auto-grow-entry.tsx")],
    files: { [join(import.meta.dir, "auto-grow-entry.tsx")]: ENTRY },
    target: "browser",
    format: "iife",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  let head = "";
  let script = "";
  for (const out of built.outputs) {
    const name = out.path.split("/").pop() as string;
    if (out.type.startsWith("text/css")) head += `<link rel="stylesheet" href="${name}">`;
    if (out.type.startsWith("text/javascript")) script = `<script src="${name}"></script>`;
    writeFileSync(join(work, name), await out.arrayBuffer().then((b) => new Uint8Array(b)));
  }
  const page = join(work, "page.html");
  writeFileSync(
    page,
    `<!doctype html><html><head>${head}<style>*{box-sizing:border-box}body{margin:0}</style></head><body><div id="room"></div>${script}</body></html>`,
  );
  return page;
}
