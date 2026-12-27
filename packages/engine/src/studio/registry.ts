import { z } from "zod";
import { sha256 } from "../crypto";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import type { Files } from "./access";
import { checkTree, delta, fileOf, hashOf } from "./source";

/** These small, original browser components ship as editable source. No workspace UI package, user data,
 * network dependency or build step is copied. Metadata travels with each install and export. */
const edition = "1.0.0";
const license = "AGPL-3.0-only";
export const blockNames = [
  "foundations",
  "button",
  "field",
  "select",
  "dialog",
  "data-grid",
  "date-range",
  "chart",
  "user-picker",
  "channel-picker",
  "role-picker",
  "agent-picker",
  "approval-card",
  "navigation",
  "notifications",
  "dashboard",
  "form",
  "report",
  "crud",
  "settings",
] as const;
export type Block = (typeof blockNames)[number];
const foundations = `:root{color-scheme:light dark;--paper:#f5f6f9;--panel:white;--ink:#172b38;--muted:#536579;--line:#d7e0e9;--accent:#006958;--unit:.5rem;font:100%/1.55 system-ui,sans-serif;color:var(--ink);background:var(--paper)}
@media(prefers-color-scheme:dark){:root{--paper:#111a22;--panel:#192631;--ink:#eef5fc;--muted:#b0c3d2;--line:#344855;--accent:#6fe0c4}}
:root[data-theme=dark]{--paper:#111a22;--panel:#192631;--ink:#eef5fc;--muted:#b0c3d2;--line:#344855;--accent:#6fe0c4;color-scheme:dark}
:root[data-theme=light]{--paper:#f5f6f9;--panel:white;--ink:#172b38;--muted:#536579;--line:#d7e0e9;--accent:#006958;color-scheme:light}
*{box-sizing:border-box}body{margin:auto;max-width:68rem;padding:clamp(1rem,4vw,3rem);overflow-wrap:anywhere}header,footer,main,section{display:grid;gap:1rem;margin-block-end:1.5rem}
h1,h2,p,figure{margin:0}h1{font-size:clamp(1.75rem,5vw,3.25rem);line-height:1.09;letter-spacing:-.035em}p,small{color:var(--muted)}a{color:var(--accent)}
article,fieldset{padding:clamp(.875rem,3vw,1.5rem);border:1px solid var(--line);background:var(--panel);border-radius:1rem;min-inline-size:0;overflow:auto}
ul{padding-inline-start:1.25rem}label{display:grid;gap:var(--unit);margin-block:var(--unit)}input,button,select,textarea{font:inherit;color:inherit;max-width:100%;min-height:2.75rem;background:var(--panel);border:1px solid var(--line);border-radius:.6rem;padding:var(--unit) 1rem}
button{background:var(--ink);color:var(--paper);cursor:pointer;font-weight:600}button:disabled{opacity:.6;cursor:default}:focus-visible{outline:3px solid var(--accent);outline-offset:.25rem}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}td,th{text-align:start;border-bottom:1px solid var(--line);padding:.65rem}
.layout{display:grid;gap:1rem;grid-template-columns:repeat(auto-fit,minmax(min(15rem,100%),1fr))}progress{accent-color:var(--accent);max-width:100%}output{display:block;font-size:1.5rem;font-weight:600}
`;
const snippets: Record<Block, string> = {
  foundations,
  button: '<button type="button">Continue</button>',
  field: '<label>Title<input required maxlength="80" name="title"></label>',
  select: '<label>Priority<select name="priority"><option>Normal</option><option>High</option></select></label>',
  dialog:
    '<button commandfor="details" command="show-modal">Details</button><dialog id="details"><form method="dialog"><h2>Details</h2><button>Close</button></form></dialog>',
  "data-grid":
    "<article><table><caption>Work by team</caption><thead><tr><th>Team</th><th>Completed</th></tr></thead><tbody><tr><td>Product</td><td>16</td></tr><tr><td>Design</td><td>12</td></tr></tbody></table></article>",
  "date-range":
    '<fieldset><legend>Period</legend><label>From<input type="date" name="start" required></label><label>To<input type="date" name="end" required></label></fieldset>',
  chart:
    '<article><h2>Weekly progress</h2><label>Product · 80%<progress max="100" value="80"></progress></label><label>Design · 60%<progress max="100" value="60"></progress></label></article>',
  "user-picker": picker("user"),
  "channel-picker": picker("channel"),
  "role-picker": picker("role"),
  "agent-picker": picker("agent"),
  "approval-card":
    '<article><h2>Pending review</h2><p>Open the host to review this request before it runs.</p><button data-host="approvals">Review request</button></article>',
  navigation:
    '<nav aria-label="Pages"><a href="#main">Overview</a> · <button data-host="home">Workspace</button></nav>',
  notifications: '<button data-host="notify">Enable updates</button><p role="status" data-status></p>',
  dashboard:
    '<div class="layout"><article><p>Completed</p><output>28</output></article><article><p>Remaining</p><output>12</output></article></div>',
  form: '<form id="request"><label>Request<input required name="title" maxlength="80"></label><button>Submit</button></form><p role="status" data-status></p>',
  report:
    '<article><h2>Monthly report</h2><p>28 of 40 tasks complete</p><progress value="28" max="40"></progress></article>',
  crud: '<article><h2>Inventory</h2><form id="add"><label>Item<input required name="title" maxlength="80"></label><button>Add item</button></form><ul id="items"></ul></article>',
  settings:
    '<label>Theme<select id="theme"><option value="">System</option><option value="light">Light</option><option value="dark">Dark</option></select></label>',
};
function picker(kind: string) {
  return `<label>Choose a ${kind}<select data-picker="${kind}"><option value="">Select a ${kind}</option></select></label>`;
}
export const block = z.enum(blockNames);
const location = (name: Block) => (name === "foundations" ? "web/base.css" : `components/${name}.html`);
const source = (name: Block) => snippets[name] + "\n";
export function registryItem(name: Block) {
  if (!block.safeParse(name).success) throw new NotFoundError();
  const path = location(name);
  const content = source(name);
  return {
    $schema: "https://ui.shadcn.com/schema/registry-item.json",
    name,
    type: "registry:block" as const,
    title: name.replaceAll("-", " "),
    description: `Portable ${name} source for a static app`,
    dependencies: [],
    registryDependencies: [],
    files: [{ type: "registry:file" as const, path, target: path, content }],
    meta: { version: edition, license, sha256: sha256(content), source: "workspace-apps/registry" },
  };
}
export function registry() {
  return {
    $schema: "https://ui.shadcn.com/schema/registry.json",
    name: "workspace-apps",
    homepage: "https://github.com/educup/educup-os",
    items: blockNames.map(registryItem),
  };
}

const lock = "components.lock.json";
const lockfile = z
  .object({
    version: z.literal(1),
    items: z.partialRecord(
      block,
      z
        .object({ version: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/), license: z.string().min(1) })
        .strict(),
    ),
  })
  .strict();
export function install(files: Files, names: Block[], apply = true) {
  let stored: z.infer<typeof lockfile>;
  try {
    stored = lockfile.parse(JSON.parse(fileOf(files, lock) ?? '{"version":1,"items":{}}'));
  } catch {
    throw new ValidationError("Repair the component lockfile first");
  }
  const changed = { ...files };
  const conflicts: string[] = [];
  const details = [];
  for (const name of new Set(names)) {
    const item = registryItem(name);
    const path = location(name);
    const previous = stored.items[name];
    const hash = hashOf(files, path);
    if (hash !== item.meta.sha256 && (hash !== null || previous) && previous?.sha256 !== hash) {
      conflicts.push(path);
      continue;
    }
    details.push({ path, previous: hash, next: item.meta.sha256, content: source(name), license, version: edition });
    changed[path] = source(name);
    stored.items[name] = { version: edition, sha256: item.meta.sha256, license };
  }
  changed[lock] = JSON.stringify(stored, null, 2) + "\n";
  checkTree(changed);
  if (apply && conflicts.length)
    throw new ConflictError("Review customized components before applying the update", "draft_conflict", {
      paths: conflicts,
    });
  return { files: apply ? changed : files, changed: delta(files, changed), conflicts, details };
}
export const markup = (name: Block) => source(name);
