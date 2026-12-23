/**
 * The bench's workspace ten times larger, to see what grows with a workspace's size: 300 people, 200 agents, 400
 * channels (the owner in 150 of them), 300 DMs, #general with 50,000 messages, threads of 1,000 replies, 3,000 tasks,
 * 2,000 files, 500 wiki pages and 5,000 notifications.
 *
 *   bun apps/server/scripts/perf/seed-large.ts <folder made by seed-pages.ts> <new data folder>
 *
 * It starts from a copy of the usual folder and keeps all of it, the same ids in `seed.json` too, so both benches open
 * the same things on either and only the size differs. The rest is written straight into the database, the server
 * stopped, in a few statements each: new rows are copies of the ones the app made there, with their own ids, names and
 * times. Nothing is left waiting to run.
 */
import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createDatabase, pgliteUrl, type SQL, sql } from "@agenteschat/db";
import { sha256 } from "@agenteschat/engine";

const [from, dir] = process.argv.slice(2);
const names = from && existsSync(join(from, "seed.json")) ? readFileSync(join(from, "seed.json"), "utf8") : "";
if (!from || !dir || !names.includes("taskChannelId") || (existsSync(dir) && readdirSync(dir).length > 0)) {
  console.error("usage: bun apps/server/scripts/perf/seed-large.ts <folder made by seed-pages.ts> <new data folder>");
  process.exit(2);
}
const seed = JSON.parse(names) as { orgId: string; channelId: string };
const org = sql`${seed.orgId}::uuid`;
const general = sql`${seed.channelId}::uuid`;

const SIZE = {
  people: 300,
  agents: 200,
  channels: 400,
  /** Of the channels, the ones the owner is in. */
  mine: 150,
  dms: 300,
  /** Top-level messages of #general, over a year. */
  messages: 50_000,
  /** Messages of each new channel and DM. */
  each: 60,
  eachDm: 20,
  /** Threads of #general with this many replies. */
  longThreads: 4,
  replies: 1_000,
  tasks: 3_000,
  files: 2_000,
  pages: 500,
  notifications: 5_000,
};

cpSync(from, dir, { recursive: true });
const base = /^PUBLIC_URL=(.*)$/m.exec(readFileSync(join(dir, ".env"), "utf8"))?.[1] ?? "http://127.0.0.1:4310";
// Once up and down, so the folder's tables are this checkout's.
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
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", LOG_LEVEL: "warn" },
    stdin: "pipe",
    stdout: "ignore",
    stderr: "inherit",
  },
);
for (let i = 0; ; i++) {
  if (server.exitCode !== null || i > 360) throw new Error("the server didn't start");
  const up = await fetch(`${base}/api/health`).then(
    (r) => r.ok,
    () => false,
  );
  if (up) break;
  await Bun.sleep(500);
}
server.stdin.end();
await server.exited;

const { db, close } = createDatabase({ url: pgliteUrl(join(dir, "db")), poolMax: 1 });
const rowsOf = <T>(result: unknown) => (Array.isArray(result) ? result : (result as { rows: unknown[] }).rows) as T[];
const started = Date.now();
async function write(what: string, statement: SQL) {
  const at = Date.now();
  await db.execute(statement);
  console.log(`seed: ${what}, ${((Date.now() - at) / 1000).toFixed(1)} s`);
}
const count = async (statement: SQL) => Number(rowsOf<{ n: number }>(await db.execute(statement))[0]?.n ?? 0);

// The same choices every time.
await db.execute(sql`select setseed(0.42)`);
const [owner] = rowsOf<{ id: string }>(
  await db.execute(sql`select user_id as id from organization_members where org_id = ${org} and role = 'owner'`),
);
if (!owner) throw new Error("no owner");
const ana = owner.id;

// ── People and agents ──
const FIRST =
  "Alba Bao Caio Dalia Emre Farid Greta Hugo Ines Jamal Kaori Leif Mina Nuno Oona Pavel Quim Rosa Sven Tara".split(" ");
const LAST =
  "Alves Bauer Castro Dias Eriksen Fontana Gomes Haddad Ito Jansen Kaya Lopez Meyer Nair Okafor Park Rossi Silva Tanaka Vargas".split(
    " ",
  );
const list = (words: string[]) =>
  sql`array[${sql.join(
    words.map((w) => sql`${w}`),
    sql`, `,
  )}]::text[]`;
const have = {
  people: await count(sql`select count(*) as n from organization_members where org_id = ${org}`),
  agents: await count(
    sql`select count(*) as n from agents where org_id = ${org} and deleted_at is null and builtin is null`,
  ),
  channels: await count(sql`select count(*) as n from channels where org_id = ${org} and kind = 'channel'`),
  dms: await count(sql`select count(*) as n from channels where org_id = ${org} and kind = 'dm'`),
};
await write(
  "people",
  sql`with who as (
      select n, (${list(FIRST)})[1 + n % 20] as first, (${list(LAST)})[1 + (n / 20) % 20] as last
      from generate_series(0, ${SIZE.people - have.people - 1}::int) n
    ), people as (
      insert into users (id, name, email, email_verified, locale)
      select 'scale_' || n, first || ' ' || last, lower(first || '.' || last) || n || '@example.com', true, 'en' from who
      returning id
    )
    insert into organization_members (org_id, user_id, role, handle)
    select ${org}, 'scale_' || n, 'member', lower(first || last) from who, (select count(*) from people) done`,
);
await write(
  "agents",
  sql`insert into agents
    select (jsonb_populate_record(a, jsonb_build_object(
      'id', gen_random_uuid(),
      'name', w.name,
      'handle', lower(w.name) || w.n,
      'role', (array['Support', 'Engineering', 'Sales', 'Research', 'Design'])[1 + w.n % 5],
      'owner_user_id', case when w.n % 4 = 0 then ${ana}::text else 'scale_' || w.n end
    ))).*
    from agents a cross join (
      select n, (${list("Aria Bolt Cleo Dash Echo Finn Gaia Halo Indy Juno Kilo Lyra Moss Nova Onyx Pico Quill Rune Sage Tess".split(" "))})[1 + n % 20] as name
      from generate_series(1, ${SIZE.agents - have.agents}::int) n
    ) w where a.org_id = ${org} and a.handle = 'theo'`,
);
await write(
  "what agents may do",
  sql`insert into agent_scopes
    select (jsonb_populate_record(s, jsonb_build_object('id', gen_random_uuid(), 'agent_id', b.id))).*
    from agent_scopes s join agents a on a.id = s.agent_id and a.handle = 'theo' and a.org_id = ${org}
    cross join (select id from agents where org_id = ${org} and handle ~ '[0-9]$') b`,
);

// ── Channels, who is in them, DMs ──
await write(
  "channels",
  sql`insert into channels (org_id, name, topic, visibility, created_by_user_id, created_at)
    select ${org}, (array['team', 'project', 'client', 'region', 'launch'])[1 + n % 5] || '-' || n, 'Where project ' || n || ' happens.',
      (case when n % 11 = 0 then 'private' else 'public' end)::channel_visibility, ${ana}, now() - n * interval '1 hour'
    from generate_series(1, ${SIZE.channels - have.channels}::int) n`,
);
// #general holds everyone; each new channel 20 people and three agents; the owner the first ones, some private.
await write(
  "who is in them",
  sql`with fresh as (
      select id, substring(name from '[0-9]+$')::int as n from channels
      where org_id = ${org} and kind = 'channel' and name ~ '^(team|project|client|region|launch)-[0-9]+$'
    ), people as (
      select user_id, row_number() over (order by user_id) - 1 as i from organization_members
      where org_id = ${org} and user_id <> ${ana}
    ), helpers as (
      select id, row_number() over (order by handle) - 1 as i from agents
      where org_id = ${org} and deleted_at is null and builtin is null
    )
    insert into channel_members (org_id, channel_id, user_id, agent_id)
    select ${org}, ${general}, user_id, null::uuid from people
    union all select ${org}, ${general}, null, id from helpers
    union all select ${org}, f.id, ${ana}, null from fresh f where f.n <= ${SIZE.mine - have.channels}::int
    union all select ${org}, f.id, p.user_id, null from fresh f join people p on (p.i + f.n * 7) % 15 = 0
    union all select ${org}, f.id, null, h.id from fresh f join helpers h on (h.i + f.n * 3) % 65 = 0
    on conflict do nothing`,
);
const newDms = SIZE.dms - have.dms;
const others = rowsOf<{ key: string; user_id: string | null; agent_id: string | null }>(
  await db.execute(sql`select * from (
      (select 'a:' || id as key, null as user_id, id as agent_id from agents where org_id = ${org} and handle ~ '[0-9]$' order by handle)
      union all (select 'u:' || user_id, user_id, null from organization_members where org_id = ${org} and user_id like 'scale%' order by user_id)
    ) x limit ${newDms}`),
);
// As `openDm` names them.
const dms = others.map((other) => {
  const key = [`u:${ana}`, other.key].sort().join("|");
  return { ...other, dm_key: key, name: `dm-${sha256(`${seed.orgId}|${key}`).slice(0, 20)}` };
});
await write(
  "DMs",
  sql`with d as (
      select * from jsonb_to_recordset(${JSON.stringify(dms)}::jsonb) as x(name text, dm_key text, user_id text, agent_id uuid)
    ), made as (
      insert into channels (org_id, name, visibility, kind, dm_key, created_by_user_id)
      select ${org}, name, 'private', 'dm', dm_key, ${ana} from d returning id, dm_key
    )
    insert into channel_members (org_id, channel_id, user_id, agent_id)
    select ${org}, made.id, ${ana}, null::uuid from made
    union all select ${org}, made.id, d.user_id, d.agent_id from made join d using (dm_key)`,
);

// ── Messages: the words the usual seed wrote, said again by whoever is in the place ──
await db.execute(sql`create temp table said as
  select row_number() over (partition by who order by id) - 1 as i, count(*) over (partition by who) as n, who, body
  from (select id, author_type = 'agent' as who, body from messages
    where org_id = ${org} and body <> '' and length(body) < 6000 order by id limit 4000) m`);
await db.execute(sql`create temp table shown as
  select row_number() over (order by id) - 1 as i, count(*) over () as n, meta from messages
  where org_id = ${org} and channel_id = ${general} and meta ? 'artifacts'`);
await db.execute(sql`create temp table place as
  select c.id, c.kind, c.name, array_remove(array_agg(m.user_id), null) as people, array_remove(array_agg(m.agent_id), null) as agents
  from channels c join channel_members m on m.channel_id = c.id where c.org_id = ${org} group by c.id`);
await db.execute(
  sql`create temp table todo (channel_id uuid, thread_id uuid, at timestamptz, r1 float, r2 float, r3 float, files boolean)`,
);
await db.execute(sql`insert into todo
  select ${general}, null, now() - (1 - n / ${SIZE.messages}::float) * interval '365 days' - random() * interval '1 minute', random(), random(), random(), random() < 0.05
  from generate_series(1, ${SIZE.messages}::int - (select count(*)::int from messages where channel_id = ${general} and thread_id is null)) n`);
await db.execute(sql`insert into todo
  select p.id, null, now() - (1 - n / ${SIZE.each}::float) * interval '40 days' - random() * interval '1 hour', random(), random(), random(), false
  from place p, generate_series(1, ${SIZE.each}::int) n
  where p.name ~ '^(team|project|client|region|launch)-[0-9]+$'`);
await db.execute(sql`insert into todo
  select p.id, null, now() - (1 - n / ${SIZE.eachDm}::float) * interval '60 days' - random() * interval '1 day', random(), random(), random(), false
  from place p, generate_series(1, ${SIZE.eachDm}::int) n
  where p.kind = 'dm' and p.name = any(${list(dms.map((d) => d.name))})`);
// Their replies end before what the owner last read: with one unread, the conversation opens at that thread's root.
await db.execute(sql`insert into todo
  select ${general}, root.id, root.created_at + n * (now() - interval '3 days' - root.created_at) / ${SIZE.replies + 1}::float, random(), random(), random(), random() < 0.02
  from (select id, created_at from messages where channel_id = ${general} and thread_id is null and created_at < now() - interval '20 days'
    order by created_at desc limit ${SIZE.longThreads}) root, generate_series(1, ${SIZE.replies}::int) n`);
await write(
  "messages",
  sql`insert into messages (id, created_at, org_id, channel_id, thread_id, author_type, author_user_id, author_agent_id, body, meta, origin, mentioned_user_ids)
    select uuidv7(t.at - now()), t.at, ${org}, t.channel_id, t.thread_id,
      (case when t.agent then 'agent' else 'person' end)::author_type,
      case when t.agent then null else t.people[1 + floor(t.r2 * cardinality(t.people))::int] end,
      case when t.agent then t.agents[1 + floor(t.r2 * cardinality(t.agents))::int] end,
      s.body, coalesce(f.meta, '{}'::jsonb), case when t.agent then 'agent' else 'person' end,
      case when s.body like '@ana %' then array[${ana}]::text[] else '{}'::text[] end
    from (select todo.*, place.people, place.agents, cardinality(place.agents) > 0 and r1 < 0.4 as agent from todo join place on place.id = todo.channel_id) t
    join said s on s.who = t.agent and s.i = floor(t.r3 * s.n)::int
    left join shown f on t.files and f.i = floor(t.r1 * f.n)::int`,
);
await write(
  "what the owner read",
  sql`insert into channel_reads (org_id, channel_id, user_id, last_read_at)
    select ${org}, c.id, ${ana}, case when row_number() over (order by c.name) % 5 = 0 then now() - interval '2 days' else now() end
    from channels c join channel_members m on m.channel_id = c.id and m.user_id = ${ana} where c.org_id = ${org}
    on conflict do nothing`,
);

// ── Tasks, files, the wiki, the inbox ──
await write(
  "tasks",
  sql`with last as (select max(number) as number from issues where org_id = ${org}),
      made as (
        insert into issues
        select (jsonb_populate_record(i, jsonb_build_object(
          'id', gen_random_uuid(), 'number', last.number + g, 'title', regexp_replace(i.title, '^Task [0-9]+', 'Task ' || (last.number + g)),
          'status', (enum_range(null::issue_status))[1 + g % cardinality(enum_range(null::issue_status))],
          'priority', (enum_range(null::issue_priority))[1 + g % cardinality(enum_range(null::issue_priority))],
          'board_rank', i.board_rank - g * 1000, 'created_at', now() - g * interval '1 hour', 'updated_at', now() - g * interval '40 minutes',
          'due_date', case when g % 3 = 0 then current_date + (g % 60) - 20 end
        ))).*
        from last cross join generate_series(1, ${SIZE.tasks}::int - (select count(*)::int from issues where org_id = ${org})) g
        join issues i on i.org_id = ${org} and i.number = 1 + g % 100
        returning id, number, created_at
      ), counter as (update issue_counters set last = (select max(number) from made) where org_id = ${org}),
      event as (
        insert into issue_activity (id, org_id, issue_id, kind, author_type, author_id, text, event, data, created_at)
        select gen_random_uuid(), ${org}, id, 'event', 'person', ${ana}, '', 'created', '{}'::jsonb, created_at from made
      )
    insert into issue_assignees (org_id, issue_id, assignee_type, assignee_id)
    select ${org}, id, case when number % 2 = 0 then 'agent' else 'person' end,
      case when number % 2 = 0 then (select id::text from agents where org_id = ${org} and deleted_at is null and builtin is null order by handle offset number % 200 limit 1)
        when number % 9 = 0 then ${ana} else 'scale_' || number % 280 end
    from made where number % 5 <> 0`,
);
await db.execute(sql`create temp table copies as
  select a.id as source, gen_random_uuid() as id, g, a.kind from generate_series(1, ${SIZE.files}::int - (select count(*)::int from artifacts where org_id = ${org})) g
  join (select id, kind, row_number() over (order by created_at) - 1 as i, count(*) over () as n from artifacts
    where org_id = ${org} and kind in ('file', 'document') and deleted_at is null) a on a.i = g % a.n`);
await write(
  "folders",
  sql`insert into drive_folders (id, org_id, name, created_by_type, created_by_id)
    select gen_random_uuid(), ${org}, 'Folder ' || n, 'person', ${ana} from generate_series(1, 40) n`,
);
await write(
  "files",
  sql`insert into artifacts
    select (jsonb_populate_record(a, jsonb_build_object('id', c.id, 'title', c.g || ' ' || a.title,
      'channel_id', case when c.g % 3 = 0 then null else a.channel_id end, 'conversation_channel_id', null, 'conversation_root_id', null,
      'folder_id', case when c.g % 4 = 0 then (select id from drive_folders where org_id = ${org} and name = 'Folder ' || (1 + c.g % 40)) end,
      'created_at', now() - c.g * interval '3 hours', 'updated_at', now() - c.g * interval '2 hours'))).*
    from copies c join artifacts a on a.id = c.source`,
);
await write(
  "their versions",
  sql`insert into artifact_versions
    select (jsonb_populate_record(v, jsonb_build_object('id', gen_random_uuid(), 'artifact_id', c.id))).*
    from copies c join artifact_versions v on v.artifact_id = c.source`,
);
await write(
  "their documents",
  sql`insert into live_docs
    select (d.r).* from (select jsonb_populate_record(l, jsonb_build_object('artifact_id', c.id)) as r
      from copies c join live_docs l on l.artifact_id = c.source) d`,
);
await write(
  "wiki pages",
  sql`with made as (
        insert into wiki_pages
        select (jsonb_populate_record(t, jsonb_build_object('id', gen_random_uuid(), 'slug', 'note-' || g, 'title', 'Note ' || g,
          'folder', (array['product', 'support', 'engineering', 'sales', 'people'])[1 + g % 5] || '/area ' || (g % 12),
          'tags', jsonb_build_array('tag-' || g % 15), 'created_at', now() - g * interval '5 hours', 'updated_at', now() - g * interval '4 hours'))).*
        from wiki_pages t cross join generate_series(1, ${SIZE.pages}::int - (select count(*)::int from wiki_pages where org_id = ${org})) g
        where t.org_id = ${org} and t.slug = 'guide-1'
        returning *
      )
    insert into wiki_page_versions (org_id, page_id, version, title, body, folder, tags, author_type, author_id)
    select org_id, id, version, title, body, folder, tags, created_by_type, created_by_id from made`,
);
await write(
  "notifications",
  sql`insert into notifications (id, org_id, user_id, kind, waiting, group_key, actors, source, latest, read_at, created_at, updated_at)
    select gen_random_uuid(), ${org}, ${ana}, k.kind, false, k.kind || ':' || m.id,
      jsonb_build_array(jsonb_build_object('type', case when m.author_agent_id is null then 'user' else 'agent' end, 'id', coalesce(m.author_agent_id::text, m.author_user_id))),
      jsonb_strip_nulls(jsonb_build_object('channelId', m.channel_id, 'threadId', m.thread_id, 'messageId', m.id, 'label', '#' || m.name)),
      jsonb_build_object('text', left(m.body, 140)), case when m.i % 6 = 0 then null else m.created_at + interval '1 hour' end, m.created_at, m.created_at
    from (select msg.*, c.name, row_number() over (order by msg.created_at desc) as i from messages msg
        join channels c on c.id = msg.channel_id and c.kind = 'channel'
        join channel_members mine on mine.channel_id = c.id and mine.user_id = ${ana}
        where msg.org_id = ${org} and msg.author_user_id is distinct from ${ana} and msg.body <> ''
        order by msg.created_at desc limit ${SIZE.notifications}) m,
      lateral (select case when m.author_agent_id is not null then 'agent_reply' when m.thread_id is not null then 'thread_reply' else 'mention' end as kind) k`,
);

// ── Found by the search, as the app's own ──
await write(
  "the search's words",
  sql`insert into search_documents (org_id, kind, source_id, channel_ids, title, body, source_created_at, legacy_indexer)
    select m.org_id, 'message', m.id, array[m.channel_id], '', m.body, m.created_at, null::boolean from messages m
      where m.org_id = ${org} and m.body <> '' and m.deleted_at is null
    union all select org_id, 'issue', id, '{}'::uuid[], '#' || number || ' ' || title, coalesce(description, ''), created_at, null::boolean from issues where org_id = ${org}
    on conflict do nothing`,
);
await db.execute(sql`delete from outbox where status = 'pending'`);
await write("the planner's counts", sql`analyze`);

const TOTALS = {
  people: sql`select count(*) as n from organization_members where org_id = ${org}`,
  agents: sql`select count(*) as n from agents where org_id = ${org} and deleted_at is null and builtin is null`,
  channels: sql`select count(*) as n from channels where org_id = ${org} and kind = 'channel'`,
  "of them the owner's": sql`select count(*) as n from channels c join channel_members m on m.channel_id = c.id and m.user_id = ${ana} where c.org_id = ${org} and c.kind = 'channel'`,
  DMs: sql`select count(*) as n from channels where org_id = ${org} and kind = 'dm'`,
  messages: sql`select count(*) as n from messages where org_id = ${org}`,
  "in #general": sql`select count(*) as n from messages where channel_id = ${general} and thread_id is null`,
  "in the longest thread": sql`select max(n) as n from (select count(*) as n from messages where channel_id = ${general} and thread_id is not null group by thread_id) t`,
  tasks: sql`select count(*) as n from issues where org_id = ${org}`,
  files: sql`select count(*) as n from artifacts where org_id = ${org}`,
  "wiki pages": sql`select count(*) as n from wiki_pages where org_id = ${org}`,
  notifications: sql`select count(*) as n from notifications where org_id = ${org}`,
};
const totals: string[] = [];
for (const [what, statement] of Object.entries(TOTALS)) totals.push(`${await count(statement)} ${what}`);
await close();
writeFileSync(join(dir, "seed.json"), names);
console.log(
  `the large folder is ready in ${Math.round((Date.now() - started) / 1000)} s: ${dir}\n${totals.join(", ")}`,
);
