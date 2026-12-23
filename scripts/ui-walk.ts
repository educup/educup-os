/**
 * Walks the built web app as a person would, in headless Chrome on a busy workspace (apps/server/scripts/perf/seed.ts):
 * on each page, every control pressed once with a real mouse, key, right button or finger, and what each press leaves
 * written down: the address, what opened and its words, where the focus is, the notices, the console's errors and the
 * requests that failed. Escape and Back are then tried from there. Two builds walked the same way are compared by
 * `--against`.
 *
 *   bun run --cwd apps/web build
 *   bun scripts/ui-walk.ts <seeded folder> --out <json> [--dist <dir>] [--against <json>] [--only <page>,…]
 *     [--by mouse|enter|space|right|touch|hold|hover] [--each 2] [--pictures <folder>] [--port 4311]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { openApp } from "./ui-bench-app";
import { compare, IN_PAGE, type Seen, type Step, walker } from "./ui-walk-page";

const { values: flags, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    dist: { type: "string" },
    out: { type: "string" },
    against: { type: "string" },
    only: { type: "string" },
    by: { type: "string", default: "mouse" },
    each: { type: "string", default: "2" },
    pictures: { type: "string" },
    port: { type: "string" },
  },
});
const seeded = positionals[0];
if (flags.against && flags.out && !seeded) {
  compare(JSON.parse(readFileSync(flags.against, "utf8")), JSON.parse(readFileSync(flags.out, "utf8")));
  process.exit(0);
}
if (!seeded || !existsSync(join(seeded, "seed.json"))) {
  console.error("usage: bun scripts/ui-walk.ts <seeded folder> --out <json> [--dist dir] [--against json]");
  process.exit(2);
}
if (flags.pictures) mkdirSync(flags.pictures, { recursive: true });

const touch = flags.by === "touch";
const app = await openApp({
  seeded,
  dist: flags.dist,
  cpu: 1,
  before: IN_PAGE,
  port: flags.port ? Number(flags.port) : undefined,
});
const { seed, owner } = app;
const w = await walker(app, { touch, calm: true });

async function pagesOf() {
  const org = `/org/${seed.orgId}`;
  const api = (path: string) => `/api/app/organizations/${seed.orgId}${path}`;
  const { channels } = await owner(api("/channels"));
  const { agents } = await owner(api("/agents"));
  const { dms } = await owner(api("/dms"));
  const { artifacts } = await owner(api("/artifacts?limit=60"));
  const second = channels.find((c: { id: string }) => c.id !== seed.channelId);
  const ofKind = (kind: string) => artifacts.find((a: { kind: string }) => a.kind === kind)?.id;
  const withPerson = dms.find((d: { with: { type: string } }) => d.with.type === "person");
  const pages: Record<string, string> = {
    home: `${org}/home`,
    channel: `${org}/c/${second.id}`,
    general: `${org}/c/${seed.channelId}`,
    "dm agent": `${org}/dm/agent/${agents[0].id}`,
    ...(withPerson ? { "dm person": `${org}/dm/person/${withPerson.with.id}` } : {}),
    threads: `${org}/threads`,
    unreads: `${org}/unreads`,
    inbox: `${org}/notifications`,
    tasks: `${org}/issues`,
    task: `${org}/issues/1`,
    calendar: `${org}/calendar`,
    drive: `${org}/drive`,
    document: `${org}/drive/${ofKind("document")}`,
    file: `${org}/drive/${ofKind("file")}`,
    wiki: `${org}/wiki`,
    dashboards: `${org}/dashboards`,
    routines: `${org}/routines`,
    skills: `${org}/skills`,
    connectors: `${org}/connectors`,
    code: `${org}/code`,
    agents: `${org}/agents`,
    agent: `${org}/agents/${agents[0].id}`,
    "agent new": `${org}/agents/new`,
    members: `${org}/members`,
    team: `${org}/team`,
    search: `${org}/search?q=release`,
    "task manager": `${org}/task-manager`,
    settings: `${org}/settings`,
  };
  for (const s of await sections()) pages[`settings ${s}`] = `${org}/settings/${s}`;
  return pages;
}
/** The settings' own entries, as their column lists them. */
async function sections() {
  await w.load(`/org/${seed.orgId}/settings`);
  const links = await w.run<string[]>(
    `[...document.querySelectorAll('a[href*="/settings/"]')].map((a) => a.getAttribute("href").split("/settings/")[1].split(/[?#]/)[0])`,
  );
  return [...new Set(links)].filter((s) => s && !s.includes("/"));
}

/** What a walk must not do in passing: leave, delete, sign out, or open another program. */
const NEVER =
  /sign out|log out|delete|leave|remove|archive|deactivate|disconnect|switch account|revoke|reset|purge|uninstall/i;

let fresh = (path: string) => w.load(path);
const OFFERS = "window.__walk.offers()";

async function main() {
  const steps: Step[] = [];
  const all = await pagesOf();
  const kept = await w.run<string>("JSON.stringify({ ...localStorage })");
  fresh = async (path) => {
    // As it was before anything was pressed: what a press leaves for good (a side folded, a tab chosen) included.
    await w.run(
      `(() => { localStorage.clear(); for (const [k, v] of Object.entries(${kept})) localStorage.setItem(k, v); sessionStorage.clear(); })()`,
    );
    await w.load(path);
  };
  const wanted = flags.only?.split(",");
  const save = () => flags.out && writeFileSync(flags.out, JSON.stringify(steps));
  for (const [name, path] of Object.entries(all)) {
    if (wanted && !wanted.some((want) => name === want || (want.endsWith("*") && name.startsWith(want.slice(0, -1)))))
      continue;
    const from = Date.now();
    await fresh(path);
    const first = await w.look();
    const offers = await w.run<string>(OFFERS);
    steps.push({ page: name, by: "open", what: "", seen: first, noise: w.noise() });
    if (flags.pictures) await w.picture(join(flags.pictures, `${name.replaceAll(/\W+/g, "-")}.png`));
    // The sidebar is the same beside every page: walked once, from the first.
    const controls = (await w.controls(Number(flags.each))).filter(
      (c) => name === "channel" || !/ in nav(?: #\d+)?$/.test(c.key),
    );
    let done = 0;
    for (const control of controls) {
      if (NEVER.test(control.name)) continue;
      const step = await press(name, path, control, first, offers).catch((error: Error) => ({
        page: name,
        by: flags.by as string,
        what: control.key,
        seen: null,
        noise: [`walk: ${error.message.slice(0, 200)}`],
      }));
      if (step) {
        steps.push(step);
        done++;
      } else
        steps.push({ page: name, by: flags.by as string, what: control.key, seen: null, noise: ["walk: covered"] });
    }
    console.log(`${name}: ${done} of ${controls.length} controls, ${Math.round((Date.now() - from) / 1000)} s`);
    save();
  }
  save();
  const loud = steps.filter((s) => s.noise.length > 0);
  console.log(`\n${steps.length} steps, ${loud.length} with something in the console or a failed request`);
  const said = new Map<string, string[]>();
  for (const s of loud) for (const n of s.noise) said.set(n, [...(said.get(n) ?? []), `${s.page}: ${s.what}`]);
  for (const [n, where] of [...said].sort((a, b) => b[1].length - a[1].length).slice(0, 40))
    console.log(`  ${where.length}× ${n.slice(0, 260)}\n      ${where.slice(0, 3).join(" · ").slice(0, 260)}`);
  if (flags.against) compare(JSON.parse(readFileSync(flags.against, "utf8")), steps);
}

/** One control pressed, what it left, then the way back: Escape for what opened, Back for another page. */
async function press(
  page: string,
  path: string,
  control: { key: string; name: string },
  first: Seen,
  offers: string,
): Promise<Step | null> {
  if (!(await w.aim(control.key))) {
    await Bun.sleep(500);
    if (!(await w.aim(control.key))) return null;
  }
  w.noise();
  await w.act(flags.by as string, control.key);
  await w.settle();
  const seen = await w.look();
  const step: Step = { page, by: flags.by as string, what: control.key, seen, noise: [] };
  if (seen.path !== first.path) {
    await w.run("history.back()");
    await w.settle();
    step.back = await w.look();
    if (step.back.path !== first.path) await fresh(path);
  } else if (seen.layers.length > 0) {
    await w.key("Escape");
    await w.settle();
    step.escaped = await w.look();
    for (let i = 0; i < 3 && (await w.look()).layers.length > 0; i++) await w.key("Escape").then(w.settle);
    if ((await w.look()).layers.length > 0) await fresh(path);
  }
  step.noise = w.noise();
  // Left otherwise than it was found: the next one starts from the page as it opens.
  const now = await w.look();
  if (now.path !== first.path || now.panels !== first.panels || (await w.run<string>(OFFERS)) !== offers)
    await fresh(path);
  return step;
}

try {
  await main();
  await app.stop(0);
} catch (error) {
  console.error(error);
  await app.stop(1);
}
