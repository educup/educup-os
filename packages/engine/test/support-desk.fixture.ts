import "../src/index";
import { createHmac, randomUUID } from "node:crypto";
import { eq, schema } from "@agenteschat/db";
import { applyPolicy, configureAccount, previewPolicy } from "../src/support-desk/installation";
import { grant, type SupportDeps } from "../src/support-desk/policy";
import { acceptIntercom, runSupportSync } from "../src/support-desk/sync";
import { addMember, setup } from "./fixtures";

export function intercomFixture() {
  const now = Math.floor(Date.now() / 1000);
  const source = {
    id: "s1",
    type: "chat",
    body: "Help with my order",
    author: { type: "user", id: "42", name: "Example User" },
  };
  const base = {
    id: "101",
    title: "Missing delivery",
    state: "open",
    team_assignee_id: 1,
    admin_assignee_id: 5,
    priority: "urgent",
    waiting_since: now - 200,
    created_at: now - 300,
    updated_at: now - 160,
    source,
    contacts: { contacts: [{ id: "42" }] },
    tags: { tags: [{ id: "blue", name: "Blue" }] },
    statistics: { count_conversation_parts: 0, last_contact_reply_at: now - 200 },
    ai_agent_participated: true,
    ai_agent: { resolution_state: "escalated" },
  };
  const conversations = [
    base,
    { ...base, id: "102", title: "Hidden", team_assignee_id: 2 },
    {
      ...base,
      id: "103",
      title: "Subscription",
      admin_assignee_id: 0,
      state: "snoozed",
      snoozed_until: now + 900,
      updated_at: now - 90,
    },
    { ...base, id: "104", title: "Done", state: "closed", updated_at: now - 70 },
  ];
  const tickets = ["Tracker", "Customer", "Back-office"].map((category, i) => ({
    id: String(101 + i),
    ticket_id: "T" + i,
    category,
    ticket_type: { name: "Ticket", id: "20" },
    ticket_attributes: { _default_title_: "Status " + i },
    ticket_state: { id: "1", category: "submitted", internal_label: "Submitted" },
    team_assignee_id: 1,
    admin_assignee_id: 5,
    created_at: now - 900,
    updated_at: now - 360,
    contacts: { contacts: [{ id: "42" }] },
    linked_objects: {
      data: [
        { type: "conversation", id: "101" },
        { type: "conversation", id: "102" },
      ],
    },
    ticket_parts: { ticket_parts: [] },
  }));
  const admins = [
    { id: "5", name: "Shared agent", team_ids: [1], has_inbox_seat: true },
    { id: "6", name: "Operator", team_ids: [1], has_inbox_seat: true },
  ];
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  const parts: Record<string, unknown>[] = [];
  const linkedTags: { id: string; name: string }[] = [];
  const customer = {
    id: "42",
    name: "Customer",
    tags: { data: linkedTags },
    email: "case@example.com",
    phone: "hidden",
    external_id: "person-42",
    updated_at: now,
  };
  const linked: { type: string; id: string }[] = [];
  const options = {
    repeatLast: false,
    lost: false,
    limit: false,
    details: false,
    unknown: false,
    extraPage: false,
    linkMessage: false,
    emptyReply: false,
    contact404: false,
    failNext: false,
  };
  const versions: string[] = [];
  const extra = [
    { ...customer, id: "43", email: "friend@example.com", name: "Pat", role: "lead" },
    { ...customer, id: "44", email: "private@example.com", name: "Secret", role: "user" },
  ];
  const calls: string[] = [];
  const http = (async (request: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(request instanceof Request ? request.url : String(request));
    const path = url.pathname;
    if (url.origin !== "https://api.intercom.io" || init.redirect !== "error") throw new Error("Only the Intercom API");
    const h = new Headers(init.headers);
    const personal = h.get("Authorization") === "Bearer personal-fixture";
    versions.push(h.get("Intercom-Version") ?? "");
    calls.push(path);
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (path === "/auth/eagle/token") return Response.json({ access_token: "personal-fixture" });
    if (!personal && h.get("Authorization") !== "Bearer workspace-fixture") return new Response(null, { status: 401 });
    if (path === "/me")
      return Response.json({ ...admins[personal ? 1 : 0], app: { id_code: "testinbox", name: "Example Support" } });
    if (path === "/admins") return Response.json({ admins });
    if (path === "/teams")
      return Response.json({
        teams: [
          { id: "1", name: "Inbox" },
          { id: "2", name: "Restricted" },
        ],
      });
    if (path === "/conversations/search") {
      if (options.limit) return new Response(null, { status: 429, headers: { "retry-after": "90" } });
      const second = body.pagination?.starting_after === "p2";
      return Response.json({
        conversations: options.extraPage
          ? second
            ? conversations.slice(2)
            : conversations.slice(0, 2)
          : conversations,
        total_count: 4,
        pages: { next: options.extraPage && !second ? { starting_after: "p2" } : null },
      });
    }
    if (path === "/tickets/search") return Response.json({ tickets, pages: {} });
    const candidate = extra.find((p) => path === "/contacts/" + p.id);
    if (candidate) return Response.json(candidate);
    if (path === "/contacts/42/tags" && init.method === "GET") return Response.json({ data: linkedTags });
    if (path === "/contacts/42/tags" && init.method === "POST" && body.id === "green") {
      writes.push({ path, body });
      linkedTags.push({ id: "green", name: "Green" });
      return Response.json(linkedTags[0]);
    }
    if (path === "/contacts/42/tags/green" && init.method === "DELETE") {
      writes.push({ path, body });
      return Response.json(linkedTags.pop());
    }
    if (path === "/contacts/42" && options.contact404) return new Response(null, { status: 404 });
    if (path === "/contacts/42") {
      if (init.method === "PUT") {
        writes.push({ path, body });
        Object.assign(customer, body);
        customer.updated_at++;
      }
      return Response.json(customer);
    }
    if (path === "/messages" && init.method === "POST") {
      writes.push({ path, body });
      if (options.linkMessage) {
        const created = Math.floor(Date.now() / 1000);
        conversations.push({
          ...base,
          created_at: created,
          updated_at: created,
          id: "901",
          source: {
            ...source,
            type: "email",
            id: "900",
            body: body.body,
            author: { id: body.from.id, type: "admin", name: "Support" },
          },
        });
        return Response.json({ id: "900", conversation_id: "901" });
      }
      return Response.json({ id: "900" });
    }
    if ((path === "/tickets" || path === "/conversations/101/convert") && init.method === "POST") {
      writes.push({ path, body });
      const template = tickets[0];
      if (!template) throw Error("Missing ticket");
      const ticket = {
        ...template,
        id: String(500 + tickets.length),
        ticket_type: { id: body.ticket_type_id, name: "Ticket" },
        ticket_attributes: body.attributes ?? body.ticket_attributes,
      };
      tickets.push(ticket);
      return Response.json(ticket);
    }
    if (path.startsWith("/tickets/101/linked_conversations") && init.method !== "GET") {
      writes.push({ path, body });
      if (init.method === "DELETE") linked.length = 0;
      else linked.push({ type: "ticket", id: "101" });
      base.updated_at++;
      return Response.json({ id: "101" });
    }
    if (path === "/contacts/42/companies")
      return Response.json({
        data: [{ id: "org", name: "Sample school", monthly_spend: 7654321, custom_attributes: { secret: "private" } }],
      });
    if (path === "/contacts/42/segments") return Response.json({ data: [{ id: "seg", name: "Trial" }] });
    if (path === "/contacts/42/notes") return new Response(null, { status: 403 });
    if (path === "/macros")
      return Response.json({
        data: [
          { id: "1", name: "Welcome", body_text: "Hello", visible_to: "everyone" },
          { id: "2", name: "Forbidden", visible_to: "specific_teams", visible_to_team_ids: ["2"] },
        ],
      });
    if (path === "/conversations/attributes")
      return Response.json({
        data: [
          { name: "level", data_type: "integer" },
          { name: "group", data_type: "list", options: [{ label: "Open" }, { label: "Hidden", archived: true }] },
        ],
      });
    if (path === "/ticket_types" || path.startsWith("/ticket_types/")) {
      const types = ["20", "21", "22"].map((id) => ({
        id,
        name: "Type " + id,
        category: id === "22" ? "Tracker" : "Customer",
        ticket_states: {
          data: [
            { id: "1", internal_label: "New" },
            { id: "2", internal_label: "Work", external_label: "In progress" },
          ],
        },
        ticket_type_attributes: {
          data: [{ name: "level", data_type: "string", visible_to_contacts: true, required_to_create: id === "21" }],
        },
      }));
      return Response.json(
        path === "/ticket_types" ? { data: types } : (types.find((v) => v.id === path.split("/")[2]) ?? {}),
      );
    }
    if (path === "/tags")
      return Response.json({
        data: [
          { id: "blue", name: "Blue" },
          { id: "green", name: "Green" },
        ],
      });
    if (path === "/articles/search")
      return Response.json({
        data: [{ id: "1", title: "Workbook", state: "published", url: "https://example.com/a" }],
      });
    if (path.startsWith("/tickets/")) {
      const ticket = tickets.find((t) => t.id === path.split("/")[2]);
      if (ticket && path.endsWith("/change_type") && init.method === "POST") {
        ticket.ticket_type.id = body.ticket_type_id;
        ticket.ticket_state.id = body.ticket_state_id;
        Object.assign(ticket.ticket_attributes, body.ticket_attributes);
        ticket.updated_at++;
        writes.push({ path, body });
      }
      if (ticket && init.method === "PUT") {
        writes.push({ path, body });
        if (body.ticket_state_id) ticket.ticket_state.id = body.ticket_state_id;
        if (body.assignee_id) ticket.admin_assignee_id = Number(body.assignee_id);
        Object.assign(ticket.ticket_attributes, body.ticket_attributes);
        ticket.updated_at++;
      }
      if (ticket) return Response.json(ticket);
    }
    const c = conversations.find((c) => c.id === path.split("/")[2]);
    if (!c || options.unknown) return new Response(null, { status: 404 });
    if (init.method !== "GET") {
      if (options.failNext) {
        options.failNext = false;
        return new Response(null, { status: 422 });
      }
      writes.push({ path, body });
      if (path.endsWith("/customers"))
        c.contacts = { contacts: [...c.contacts.contacts, { id: body.customer.intercom_user_id }] };
      if (path.includes("/customers/"))
        c.contacts = { contacts: c.contacts.contacts.filter((v) => v.id !== path.split("/").at(-1)) };
      if (path.endsWith("/merge")) {
        const target = conversations.find((v) => v.id === String(body.merge_into_conversation_id));
        if (!target) return new Response(null, { status: 422 });
        c.state = "closed";
        c.updated_at++;
        target.updated_at = Math.floor(Date.now() / 1000);
        linked.push({ type: "conversation", id: target.id });
        return Response.json(target);
      }
      if (path.endsWith("/tags")) c.tags = { tags: [...c.tags.tags, { id: body.id, name: "Added" }] };
      if (init.method === "DELETE" && path.includes("/tags/"))
        c.tags = { tags: c.tags.tags.filter((t) => t.id !== path.split("/").at(-1)) };
      if (init.method === "PUT") Object.assign(c, body);
      if (path.endsWith("/reply") && !options.repeatLast) {
        const attachments = (body.attachment_files ?? []).map((f: { name: string; content_type: string }) => ({
          name: f.name,
          url: "https://example.com/attachment",
          content_type: f.content_type,
        }));
        parts.push({
          id: String(200 + parts.length),
          part_type: body.message_type,
          body: body.body,
          author: { id: body.admin_id, type: "admin" },
          created_at: Math.floor(Date.now() / 1000),
          attachments,
        });
        c.statistics = { ...c.statistics, count_conversation_parts: parts.length };
      }
      if (body.message_type === "close") c.state = "closed";
      if (body.message_type === "open") c.state = "open";
      if (body.message_type === "snoozed") Object.assign(c, { state: "snoozed", snoozed_until: body.snoozed_until });
      if (body.message_type === "assignment") {
        if (body.type === "team") c.team_assignee_id = Number(body.assignee_id);
        else c.admin_assignee_id = Number(body.assignee_id);
      }
      c.updated_at++;
      if (options.lost) throw new Error("Response lost");
    }
    const page = Number(url.searchParams.get("page") ?? 1);
    const full = options.details
      ? Array.from({ length: 557 }, (_, i) => ({
          id: String(i + 1),
          body: "Part " + i,
          part_type: "comment",
          created_at: now,
          redacted: i === 1,
        }))
      : parts;
    return Response.json({
      ...c,
      linked_objects: { data: linked },
      conversation_parts: {
        conversation_parts: init.method === "GET" ? full.slice((page - 1) * 100, page * 100) : full.slice(-100),
        total_count: full.length,
        pages: { next: page * 100 < full.length ? { page: page + 1 } : null },
      },
    });
  }) as typeof fetch;
  return { http, options, conversations, parts, tickets, writes, calls, customer, extra, versions };
}
export async function supportFixture(answer?: string) {
  const f = await setup(answer ? { reply: () => ({ chunks: [answer] }) } : {});
  const remote = intercomFixture();
  const other = await addMember(f.db, f.org.id, "member", "Second");
  const stranger = await addMember(f.db, f.org.id, "member", "Outside");
  const deps: SupportDeps = {
    db: f.db,
    pubsub: f.pubsub,
    keyWrappers: [f.keyWrapper],
    http: remote.http,
    publicUrl: "https://os.example.com",
    clientId: "example",
    clientSecret: "fake-private-value",
  };
  const secret = randomUUID();
  const me = { orgId: f.org.id, userId: f.owner.id };
  const account = await configureAccount(deps, me, { region: "us", token: "workspace-fixture", webhookSecret: secret });
  const actor = { ...me, connectionId: account.connectionId };
  const second = { ...actor, userId: other.id };
  const outsider = { ...actor, userId: stranger.id };
  const policy = {
    connectionId: actor.connectionId,
    revision: 1,
    label: "Test Inbox",
    enabled: true,
    replySlaMinutes: 15,
    retentionDays: 60,
    settings: {
      mappings: [actor, second].map((u, i) => ({
        userId: u.userId,
        providerAdminId: String(5 + i),
        queueIds: ["team:1"],
        grants: [...grant.options],
        useSharedSender: i === 0,
      })),
      fields: ["email", "externalId", "notes", "segments"],
      includeTickets: true,
      includeContacts: true,
      writes: true,
      historyDays: 10,
    },
  };
  const activate = async () => {
    const p = await previewPolicy(deps, me, policy);
    const result = await applyPolicy(deps, me, p.token);
    policy.revision = result.revision;
    return p;
  };
  const sync = async () => {
    await f.db
      .update(schema.supportInstallations)
      .set({ nextAttempt: new Date(1) })
      .where(eq(schema.supportInstallations.connectionId, actor.connectionId));
    return runSupportSync(deps, actor);
  };
  const webhook = async (
    id: string,
    eventId = randomUUID() as string,
    topic = "conversation.admin.replied",
    bad = false,
  ) => {
    const raw = Buffer.from(
      JSON.stringify({
        id: eventId,
        app_id: "testinbox",
        topic,
        created_at: Math.floor(Date.now() / 1000),
        data: { item: { id, body: "never retained" } },
      }),
    );
    return acceptIntercom(
      deps,
      actor.connectionId,
      "sha1=" +
        createHmac("sha1", bad ? randomUUID() : secret)
          .update(raw)
          .digest("hex"),
      raw,
    );
  };
  return { f, remote, actor, second, outsider, deps, policy, activate, sync, webhook, me, close: f.close };
}
