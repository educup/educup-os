/**
 * What the pages the desktop bench never opens need to be full (scripts/ui-bench-pages.ts), added to a copy of the
 * seeded workspace (seed.ts): a wiki of 40 pages with a long one, a dashboard of ten widgets, a canvas of 140 shapes, a
 * presentation of 24 slides, a long document, a PDF of 30 pages, one agent's memories and runs, and the messages
 * indexed for search. Made-up names and words only.
 *
 *   bun apps/server/scripts/perf/seed-pages.ts <seeded folder> <new data folder>
 *
 * What a person makes goes through the server's API; the rest is written into the database with the server stopped. The
 * new folder's `seed.json` names each page.
 */
import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createDiskBlobStore, singleStoreResolver } from "@agenteschat/adapters";
import { and, createDatabase, eq, pgliteUrl, schema, sql } from "@agenteschat/db";
import { createLiveFile } from "@agenteschat/engine";
import { addElement, addShape, addSlide, slideIdsOf } from "@agenteschat/live";

const [from, dir] = process.argv.slice(2);
if (!from || !dir || !existsSync(join(from, "seed.json"))) {
  console.error("usage: bun apps/server/scripts/perf/seed-pages.ts <seeded folder> <new data folder>");
  process.exit(2);
}
if (existsSync(dir) && readdirSync(dir).length > 0) {
  console.error(`${dir} isn't empty: this makes a new folder`);
  process.exit(2);
}
cpSync(from, dir, { recursive: true });
const seed = JSON.parse(readFileSync(join(dir, "seed.json"), "utf8")) as {
  orgId: string;
  channelId: string;
};
const { orgId } = seed;
const base = /^PUBLIC_URL=(.*)$/m.exec(readFileSync(join(dir, ".env"), "utf8"))?.[1] ?? "http://127.0.0.1:4310";

/** A PDF of `pages` pages of text, written by hand: no library makes one here. */
function pdf(pages: number): Uint8Array {
  const parts: string[] = ["%PDF-1.4\n"];
  const offsets: number[] = [];
  const add = (body: string) => {
    offsets.push(parts.join("").length);
    parts.push(`${offsets.length} 0 obj\n${body}\nendobj\n`);
  };
  const first = 4;
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add(
    `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${first + i * 2} 0 R`).join(" ")}] >>`,
  );
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (let p = 1; p <= pages; p++) {
    const lines = Array.from({ length: 44 }, (_, n) => `(Page ${p}, line ${n + 1}: the plan for the quarter.) Tj T*`);
    const text = `BT /F1 11 Tf 56 780 Td 16 TL ${lines.join(" ")} ET`;
    add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${first + p * 2 - 1} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
    );
    add(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  }
  const at = parts.join("").length;
  const rows = offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  parts.push(
    `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${rows}trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`,
  );
  return new TextEncoder().encode(parts.join(""));
}

const PARA =
  "The team ships every week. What changed is written here first, with who asked for it, what we tried and what we kept, so nobody has to ask twice.";
const section = (n: number) =>
  `## ${n}. How we handle case ${n}\n\n${PARA} ${PARA}\n\n- Read the request\n- Answer the same day\n- Write down **what we learned**, with a link to [the notes](https://example.com/notes/${n})\n\n| Step | Who | When |\n| --- | --- | --- |\n| Triage | Support | Same day |\n| Fix | Engineering | This week |\n\n\`\`\`ts\nexport const case${n} = (input: number) => input * ${n};\n\`\`\`\n`;

// ── Through the API, as people do ──
const server = Bun.spawn(
  [
    process.execPath,
    "--no-env-file",
    resolve(import.meta.dir, "../../src/native.ts"),
    "--until-stdin-ends",
    "--data",
    dir,
  ],
  {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      LOG_LEVEL: "warn",
    },
    stdin: "pipe",
    stdout: "ignore",
    stderr: "inherit",
  },
);
for (let i = 0; ; i++) {
  if (server.exitCode !== null || i > 360) throw new Error("the server didn't start");
  if (
    await fetch(`${base}/api/health`).then(
      (r) => r.ok,
      () => false,
    )
  )
    break;
  await Bun.sleep(500);
}
let cookie = "";
async function call<T>(path: string, body: object | FormData, method = "POST"): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const form = body instanceof FormData;
    const res = await fetch(base + path, {
      method,
      headers: {
        origin: base,
        cookie,
        ...(form ? {} : { "content-type": "application/json" }),
      },
      body: form ? body : JSON.stringify(body),
    });
    if (res.status === 429 && attempt < 20) {
      await Bun.sleep(Math.max(1, Number(res.headers.get("retry-after") ?? "2")) * 1000);
      continue;
    }
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    const set = res.headers.getSetCookie().map((c) => c.split(";")[0]);
    if (set.length > 0) cookie = set.join("; ");
    return (await res.json()) as T;
  }
}
const key = readFileSync(join(dir, "owner-key"), "utf8").trim();
const { token } = await call<{ token: string }>("/api/auth/owner-key", {
  key,
  name: "Ana Souza",
  email: "ana@example.com",
});
await call("/api/auth/sign-in/one-time-token", { token });
const o = (path: string) => `/api/app/organizations/${orgId}${path}`;

const long = await call<{ slug: string }>(o("/wiki/pages"), {
  title: "How we work",
  body: `# How we work\n\n${PARA}\n\n${Array.from({ length: 60 }, (_, i) => section(i + 1)).join("\n")}`,
});
for (let i = 1; i < 40; i++)
  await call(o("/wiki/pages"), {
    title: `Guide ${i}`,
    folder: ["product", "support", "engineering"][i % 3],
    body: `# Guide ${i}\n\n${PARA}\n\nSee [[How we work]].\n\n${section(i)}`,
  });
const board = await call<{ id: string }>(o("/dashboards"), {
  title: "The week",
  audience: "workspace",
  editPolicy: "owner",
});
const document = await call<{ id: string }>(o("/artifacts"), {
  title: "Quarter plan",
  channelId: null,
  content: {
    kind: "document",
    markdown: `# Quarter plan\n\n${Array.from({ length: 40 }, (_, i) => section(i + 1)).join("\n")}`,
  },
});
const form = new FormData();
form.set("file", new File([pdf(30)], "quarter-report.pdf", { type: "application/pdf" }));
const report = await call<{ id: string }>(o("/artifacts/files"), form);
// A conversation that names a task by its id: its link opens the task over the conversation.
const tasks = await call<{ id: string }>(o("/channels"), {
  name: "task-links",
  topic: "Tasks named.",
  visibility: "public",
});
const named = await fetch(base + o("/issues/by-number/5"), { headers: { cookie } });
const { id: taskId } = (await named.json()) as { id: string };
for (let i = 0; i < 9; i++)
  await call(o(`/channels/${tasks.id}/messages`), { body: `Notes on ${taskId}, part ${i + 1}` });
server.stdin.end();
await server.exited;

// ── Straight into the database, the server stopped ──
const { db, close } = createDatabase({
  url: pgliteUrl(join(dir, "db")),
  poolMax: 1,
});
const [owner] = await db
  .select({ id: schema.users.id })
  .from(schema.users)
  .where(eq(schema.users.email, "ana@example.com"));
const [agent] = await db
  .select({ id: schema.agents.id })
  .from(schema.agents)
  .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.handle, "ada")));
const [picture] = await db
  .select({ id: schema.artifacts.id })
  .from(schema.artifacts)
  .where(and(eq(schema.artifacts.orgId, orgId), eq(schema.artifacts.title, "img-006.jpg")));
if (!owner || !agent || !picture) throw new Error("the seed has no owner, no Ada or no picture");

const deps = { db, blobs: singleStoreResolver(createDiskBlobStore(join(dir, "files"))) };
const actor = { type: "person" as const, userId: owner.id };
const canvas = await createLiveFile(deps, actor, orgId, {
  kind: "canvas",
  title: "Launch map",
  init: (doc) => {
    for (let i = 0; i < 140; i++) {
      const at = { x: (i % 14) * 240, y: Math.floor(i / 14) * 200 };
      if (i % 3 === 0) addShape(doc, { type: "note", text: `Idea ${i}: ship it this week`, ...at }, null);
      else if (i % 3 === 1) addShape(doc, { type: "shape", kind: "rect", text: `Step ${i}`, ...at } as never, null);
      else addShape(doc, { type: "text", text: `Why step ${i} matters`, ...at }, null);
    }
  },
});
const deck = await createLiveFile(deps, actor, orgId, {
  kind: "slides",
  title: "Launch review",
  init: (doc) => {
    for (let i = slideIdsOf(doc).length; i < 24; i++) {
      const slide = addSlide(doc, { layout: "blank" }, null);
      addElement(
        doc,
        slide,
        {
          type: "text",
          text: `Part ${i}: what we shipped`,
          box: { x: 80, y: 60, w: 1000, h: 90 },
        },
        null,
      );
      addElement(
        doc,
        slide,
        {
          type: "text",
          text: `${PARA}\n\n${PARA}`,
          box: { x: 80, y: 180, w: 520, h: 360 },
        },
        null,
      );
      addElement(
        doc,
        slide,
        {
          type: "shape",
          text: "On time",
          box: { x: 680, y: 200, w: 380, h: 220 },
        } as never,
        null,
      );
    }
  },
});

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const WIDGETS: [title: string, w: number, h: number, spec: Record<string, unknown>][] = [
  [
    "Revenue",
    2,
    2,
    {
      kind: "kpi",
      value: 18420,
      prefix: "$",
      delta: { text: "+12%", up: true },
      spark: [3, 5, 4, 7, 6, 9, 8, 12],
    },
  ],
  ["Goal", 2, 2, { kind: "goal", pct: 62, line: "$248k of $400k", note: "On pace" }],
  [
    "Runs",
    4,
    3,
    {
      kind: "bars",
      labels: DAYS,
      values: [12, 18, 9, 24, 15, 6, 4],
      unit: "runs per day",
    },
  ],
  [
    "Orders",
    4,
    3,
    {
      kind: "line",
      labels: DAYS,
      values: [820, 940, 880, 1100, 1020, 1320, 1250],
      unit: "orders",
    },
  ],
  [
    "Next up",
    4,
    3,
    {
      kind: "list",
      rows: Array.from({ length: 6 }, (_, i) => ({
        text: `Follow up on order ${i}`,
        meta: `#${i}`,
      })),
    },
  ],
  [
    "In short",
    4,
    2,
    {
      kind: "text",
      items: ["Revenue is up on the week.", "Two orders are late."],
    },
  ],
  [
    "Site",
    4,
    2,
    {
      kind: "stats",
      items: [
        { label: "Visitors", value: 4210 },
        { label: "Views", value: 12980 },
      ],
    },
  ],
  [
    "Pages",
    4,
    3,
    {
      kind: "rank",
      unit: "sessions",
      rows: [
        { label: "/pricing", value: 1820 },
        { label: "/docs", value: 1210 },
      ],
    },
  ],
  [
    "Messages",
    8,
    2,
    {
      kind: "days",
      end: "2026-12-20",
      values: Array.from({ length: 70 }, (_, i) => (i * 7) % 11),
      unit: "messages",
    },
  ],
  [
    "Channels",
    4,
    3,
    {
      kind: "share",
      unit: "%",
      parts: [
        { label: "Chat", value: 52 },
        { label: "Email", value: 30 },
        { label: "Phone", value: 18 },
      ],
    },
  ],
];
await db.insert(schema.dashboardWidgets).values(
  WIDGETS.map(([title, w, h, spec], position) => ({
    orgId,
    dashboardId: board.id,
    agentId: agent.id,
    title,
    kind: spec.kind as string,
    spec,
    position,
    w,
    h,
    status: "ok",
    createdByUserId: owner.id,
    refreshedAt: new Date(),
  })),
);
await db.insert(schema.contextItems).values(
  Array.from({ length: 80 }, (_, i) => ({
    orgId,
    kind: (["fact", "preference", "decision", "note"] as const)[i % 4] as "fact",
    scopeType: "agent",
    scopeId: agent.id,
    agentId: agent.id,
    subjectKey: `case-${i}`,
    title: `What we learned from case ${i}`,
    content: PARA,
  })),
);
await db.execute(sql`insert into agent_runs (id, org_id, agent_id, channel_id, thread_root_id, trigger_message_id, trigger, hop, status, created_at, started_at, finished_at)
  select gen_random_uuid(), m.org_id, m.author_agent_id, m.channel_id, coalesce(m.thread_id, m.id), m.id, 'mention', 0, 'done',
    m.created_at, m.created_at, m.created_at + interval '40 seconds'
  from messages m where m.org_id = ${orgId}::uuid and m.author_agent_id = ${agent.id}::uuid order by m.created_at desc limit 200`);
await db.execute(sql`insert into search_documents (org_id, kind, source_id, channel_ids, body, source_created_at, legacy_indexer)
  select m.org_id, 'message', m.id, array[m.channel_id], m.body, m.created_at, null
  from messages m where m.org_id = ${orgId}::uuid and m.body <> '' and m.deleted_at is null
  on conflict do nothing`);
// Nothing waits to run for what was written here.
await db.execute(sql`delete from outbox where status = 'pending'`);
await close();
writeFileSync(
  join(dir, "seed.json"),
  `${JSON.stringify({ ...seed, agentId: agent.id, wikiSlug: long.slug, boardId: board.id, documentId: document.id, pdfId: report.id, pictureId: picture.id, canvasId: canvas.id, slidesId: deck.id, taskChannelId: tasks.id }, null, 2)}\n`,
);
console.log(`the folder is ready: ${dir}`);
