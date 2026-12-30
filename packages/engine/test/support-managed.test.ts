import { expect, test } from "bun:test";
import { defaultSupervisorRights, deskRights, operatorRights } from "@agenteschat/ui/support-access";
import { contactDetails, readDetail, resources } from "../src/support-desk/detail";
import { executeOperation, reviewOperation } from "../src/support-desk/operations";
import { profileActivity } from "../src/support-desk/profile-activity";
import { searchQueue } from "../src/support-desk/queue";
import { supportFixture } from "./support-desk.fixture";

type Fixture = Awaited<ReturnType<typeof supportFixture>>;
function giveRights(f: Fixture) {
  const [supervisor, operator] = f.policy.settings.mappings;
  if (!supervisor || !operator) throw new Error();
  Object.assign(supervisor, { deskRole: "supervisor", rights: deskRights });
  Object.assign(operator, {
    deskRole: "operator",
    rights: operatorRights,
    useSharedSender: true,
    grants: operator.grants.filter((g) => g !== "bulk"),
  });
  f.policy.settings.fields.push("companies");
  return supervisor;
}
const intent = (action: object, version = 1, externalId = "101") => ({
  id: crypto.randomUUID(),
  externalId,
  version,
  action,
});
const intercept = (
  f: Fixture,
  respond: (path: string, method: string, body: Record<string, unknown>, url: URL) => Response | undefined,
) => {
  f.deps.http = (async (request: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(request instanceof Request ? request.url : String(request));
    return (
      respond(url.pathname, init.method ?? "GET", init.body ? JSON.parse(String(init.body)) : {}, url) ??
      f.remote.http(request, init)
    );
  }) as typeof fetch;
};
async function start(f: Fixture) {
  await f.activate();
  await f.sync();
  await f.sync();
}

test("redaction requires a separately granted supervisor, the exact message and a fresh review. The removed text leaves search and cannot be redacted twice", async () => {
  const f = await supportFixture();
  const { remote, deps, actor, second } = f;
  try {
    const lead = giveRights(f);
    Object.assign(lead, { rights: [...defaultSupervisorRights, ...operatorRights] });
    remote.parts.push({
      id: "part1",
      part_type: "comment",
      body: "Delivery reference ABC",
      author: { type: "admin", id: "5", name: "Test" },
    });
    let calls = 0;
    intercept(f, (path, method, body) => {
      if (path !== "/conversations/redact") return;
      expect(method).toBe("POST");
      expect(body).toEqual({ conversation_id: "101", type: "conversation_part", conversation_part_id: "part1" });
      calls++;
      Object.assign(remote.parts[0] ?? {}, { redacted: true });
      return Response.json({ id: "101" });
    });
    await start(f);
    const target = { kind: "redact", source: false, id: "part1", page: 1 };
    const req = intent(target);
    await expect(reviewOperation(deps, actor, req)).rejects.toThrow();
    Object.assign(lead, { rights: deskRights });
    await f.activate();
    for (const bad of [
      { ...target, id: "missing" },
      { ...target, page: 2 },
      { ...target, source: true },
      { ...target, body: "replace" },
    ])
      await expect(reviewOperation(deps, actor, intent(bad))).rejects.toThrow();
    await expect(reviewOperation(deps, second, req)).rejects.toThrow();
    await expect(reviewOperation(deps, actor, { ...req, bulk: true })).rejects.toThrow();
    const source = await reviewOperation(deps, actor, intent({ ...target, id: "s1", source: true }));
    expect(source.impact?.excerpt).toContain("order");
    const before = await reviewOperation(deps, actor, req);
    expect(before.impact).toMatchObject({ subject: "Test", excerpt: "Delivery reference ABC" });
    Object.assign(remote.parts[0] ?? {}, { body: "Changed delivery reference ABC" });
    await expect(executeOperation(deps, actor, req, before.confirmation)).rejects.toThrow();
    const review = await reviewOperation(deps, actor, req);
    expect(calls).toBe(0);
    for (let i = 0; i < 2; i++)
      expect((await executeOperation(deps, actor, req, review.confirmation)).state).toBe("done");
    expect(calls).toBe(1);
    expect((await searchQueue(deps, actor, { query: "reference ABC", in: "messages" })).items).toEqual([]);
    const history = await readDetail(deps, { ...actor, externalId: "101", version: 1 }, 1);
    expect(history.parts.find((p) => p.id === "part1")).toMatchObject({ body: "", redacted: true });
    await expect(reviewOperation(deps, actor, intent(target))).rejects.toThrow();
  } finally {
    await f.close();
  }
});

test("merge previews recheck duplicate eligibility and counts before moving the permitted contact, without skipping validation", async () => {
  const f = await supportFixture();
  const { remote, deps, actor, second } = f;
  try {
    giveRights(f);
    const other = remote.conversations.find((c) => c.id === "103");
    const original = remote.conversations[0];
    if (!other || !original) throw Error();
    other.contacts = { contacts: [{ id: "43" }] };
    Object.assign(remote.extra[0] ?? {}, { role: "user" });
    Object.assign(remote.customer, { role: "lead" });
    let eligible = false;
    let count = 1;
    let sent = 0;
    intercept(f, (path, method, body) => {
      if (!path.startsWith("/contacts/merge")) return;
      expect(method).toBe("POST");
      expect(body).toEqual({ from: "42", into: "43" });
      if (path.endsWith("/preview"))
        return Response.json(
          eligible
            ? { allowed: true, summary: { reassignments: { conversations: { from: count, into: 7 } } } }
            : { allowed: false, reasons: ["hidden reason"] },
        );
      sent++;
      original.contacts = { contacts: [{ id: "43" }] };
      original.updated_at++;
      return Response.json(remote.extra[0]);
    });
    await start(f);
    const target = { kind: "contactMerge", contact: "42", into: "43" };
    const req = intent(target);
    await expect(reviewOperation(deps, actor, req)).rejects.toThrow();
    eligible = true;
    await expect(reviewOperation(deps, second, req)).rejects.toThrow();
    for (const bad of [
      { ...target, into: "44" },
      { ...target, into: "42" },
      { ...target, skip_duplicate_validation: true },
      { ...target, contact: "44" },
    ]) {
      await expect(reviewOperation(deps, actor, intent(bad))).rejects.toThrow();
    }
    const first = await reviewOperation(deps, actor, req);
    expect(first.impact?.moves?.conversations).toBe(1);
    expect(first.impact?.destination).toContain("Pat");
    count++;
    await expect(executeOperation(deps, actor, req, first.confirmation)).rejects.toThrow();
    expect(sent).toBe(0);
    const review = await reviewOperation(deps, actor, req);
    expect((await executeOperation(deps, actor, req, review.confirmation)).state).toBe("done");
    expect(sent).toBe(1);
  } finally {
    await f.close();
  }
});

test("a block affects only the selected contact. A changed identity or a revoked right stops the write, and a mismatched response never counts as success", async () => {
  const f = await supportFixture();
  const { remote, deps, actor, second } = f;
  try {
    const lead = giveRights(f);
    let sent = 0;
    intercept(f, (path, method) => {
      if (path !== "/contacts/42/block") return;
      expect(method).toBe("POST");
      sent++;
      return Response.json({ id: "43", blocked: true });
    });
    await start(f);
    const req = intent({ kind: "contactBlock", contact: "42" });
    await expect(reviewOperation(deps, second, req)).rejects.toThrow();
    await expect(reviewOperation(deps, actor, intent({ kind: "contactBlock", contact: "43" }))).rejects.toThrow();
    const r = await reviewOperation(deps, actor, req);
    remote.customer.name = "New name";
    await expect(executeOperation(deps, actor, req, r.confirmation)).rejects.toThrow();
    const next = await reviewOperation(deps, actor, req);
    Object.assign(lead, { rights: deskRights.filter((k) => k !== "blockContacts") });
    await f.activate();
    await expect(executeOperation(deps, actor, req, next.confirmation)).rejects.toThrow();
    expect(sent).toBe(0);
    Object.assign(lead, { rights: deskRights });
    await f.activate();
    const last = await reviewOperation(deps, actor, req);
    expect((await executeOperation(deps, actor, req, last.confirmation)).state).toBe("uncertain");
    expect((await executeOperation(deps, actor, req, last.confirmation)).state).toBe("uncertain");
    expect(sent).toBe(1);
  } finally {
    await f.close();
  }
});

test("profile lifecycle and notes require independent grants, linked targets and verified provider acknowledgments", async () => {
  const f = await supportFixture();
  const { deps, actor, second, remote } = f;
  try {
    giveRights(f);
    await start(f);
    const company = { id: "biz", name: "Example", company_id: "example-key", updated_at: 16 };
    let archived = false,
      created = false,
      linked = true;
    const note: Record<string, unknown> = {};
    const writes: string[] = [];
    const lead = { ...remote.customer, id: "73", email: "lee@example.org", role: "lead", name: "Lee" };
    intercept(f, (path, method, body) => {
      if (path === "/contacts/search")
        return Response.json({ data: created ? [lead] : [], total_count: created ? 1 : 0 });
      if (path === "/contacts" && method === "POST") {
        expect(body).toEqual({ name: "Lee", role: "lead", email: lead.email });
        created = true;
        writes.push("contact");
        return Response.json(lead);
      }
      if (path === "/contacts/73") return Response.json(lead);
      if (path === "/contacts/42/companies") return Response.json({ data: linked ? [company] : [] });
      if (path === "/companies/biz") {
        if (method === "DELETE") {
          writes.push("deleteCompany");
          linked = false;
          return Response.json({ id: "biz", deleted: true });
        }
        return Response.json(company);
      }
      if (path === "/contacts/42/notes" || path === "/companies/biz/notes") {
        expect(method).toBe("POST");
        expect(body.body).toBe("&lt;b&gt;reviewed&lt;/b&gt;");
        const human = path.startsWith("/contacts");
        const id = human ? "11" : "12";
        Object.assign(note, {
          id,
          author: { id: "5" },
          body: "<p>" + body.body + "</p>",
          company: human ? null : { id: "biz" },
          contact: human ? { id: "42" } : null,
        });
        writes.push("note" + id);
        return Response.json(note);
      }
      if (path === "/notes/11" || path === "/notes/12") return Response.json(note);
      if (path === "/contacts/42/archive" || path === "/contacts/42/unarchive") {
        expect(method).toBe("POST");
        archived = !archived;
        writes.push(archived ? "archive" : "restore");
        return Response.json({ id: "42", archived });
      }
      if (path === "/contacts/42" && method === "DELETE") {
        writes.push("delete");
        return Response.json({ id: "42", deleted: true });
      }
    });
    const run = async (action: object) => {
      const req = intent(action);
      await expect(reviewOperation(deps, second, req)).rejects.toThrow();
      const review = await reviewOperation(deps, actor, req);
      expect((await executeOperation(deps, actor, req, review.confirmation)).state).toBe("done");
      expect((await executeOperation(deps, actor, req, review.confirmation)).state).toBe("done");
    };
    const entry = { kind: "contactCreate", role: "lead", name: "Lee", email: lead.email };
    await expect(reviewOperation(deps, actor, intent({ ...entry, phone: "123" }))).rejects.toThrow();
    await run(entry);
    await expect(reviewOperation(deps, actor, intent(entry))).rejects.toThrow();
    const body = "<b>reviewed</b>";
    await run({ kind: "contactNote", contact: "42", body });
    await run({ kind: "companyNote", id: "biz", contact: "42", body });
    await run({ kind: "companyDelete", id: "biz", contact: "42" });
    await expect(
      reviewOperation(deps, actor, intent({ kind: "companyNote", id: "biz", contact: "42", body })),
    ).rejects.toThrow();
    const restore = { kind: "contactRestore", contact: "42" };
    await expect(reviewOperation(deps, actor, intent(restore))).rejects.toThrow();
    await run({ kind: "contactArchive", contact: "42" });
    const target = { ...actor, externalId: "101", version: 1 };
    expect((await readDetail(deps, target, 1)).details?.archivedContacts).toEqual(["42"]);
    await run(restore);
    await expect(reviewOperation(deps, actor, intent(restore))).rejects.toThrow();
    await run({ kind: "contactDelete", contact: "42" });
    expect(writes).toEqual(["contact", "note11", "note12", "deleteCompany", "archive", "restore", "delete"]);
  } finally {
    await f.close();
  }
});
test("profile history reads only linked companies, paginates without revealing other profiles, and binds deletion to the exact note", async () => {
  const f = await supportFixture();
  const { deps, actor, second } = f;
  try {
    giveRights(f);
    await start(f);
    let writes = 0,
      reads = 0,
      linked = true;
    const company = { id: "biz", name: "Design studio" };
    const note = {
      type: "note",
      id: "456",
      author: { name: "Sam", email: "internal@example.org" },
      created_at: 1756000103,
      body: "<p>Reading &amp; math</p><p>Level 1</p>",
      company: { id: "biz" },
    };
    const target = { ...actor, externalId: "101", version: 1 };
    intercept(f, (path, method, _, url) => {
      if (path === "/contacts/42/companies") return Response.json({ data: linked ? [company] : [] });
      if (path === "/companies/biz") return Response.json(company);
      if (path === "/companies/biz/notes") {
        reads++;
        expect(url.searchParams.get("order")).toBe("desc");
        if (url.searchParams.get("page") === "2") return Response.json({ data: [], pages: { next: null } });
        return Response.json({ data: [note], pages: { next: "https://example.org/never-follow", total_pages: 2 } });
      }
      if (path === "/contacts/42/notes") {
        reads++;
        return Response.json({ data: [{ ...note, company: undefined, contact: { id: "42" } }] });
      }
      if (path === "/contacts/42/merge_histories") {
        if (url.searchParams.get("cursor") === "k+/==") return Response.json({ data: [], has_more: false });
        return Response.json({
          data: [{ type: "merge_history", source_contact_id: "72", source_contact_role: "lead", merged_at: 1234567 }],
          has_more: true,
          next_cursor: "k+/==",
        });
      }
      if (path === "/notes/456") {
        if (method === "DELETE") {
          writes++;
          return Response.json({ type: "note", id: "456", deleted: true });
        }
        return Response.json(note);
      }
    });
    const q = { contact: "42", kind: "notes", company: "biz" };
    const summary = await contactDetails(deps, target, "42", undefined, true);
    expect(summary.notes).toBeNull();
    expect(reads).toBe(0);
    await expect(profileActivity(deps, { ...target, ...second }, q)).rejects.toThrow();
    await expect(profileActivity(deps, target, { ...q, company: "elsewhere" })).rejects.toThrow();
    await expect(profileActivity(deps, target, { ...q, contact: "99" })).rejects.toThrow();
    expect(reads).toBe(0);
    const page = await profileActivity(deps, target, q);
    expect(page).toEqual({
      items: [{ id: "456", author: "Sam", at: 1756000103, body: "Reading & math\nLevel 1" }],
      next: "2",
    });
    expect((await profileActivity(deps, target, { ...q, after: page.next })).next).toBeNull();
    expect((await profileActivity(deps, target, { ...q, company: undefined })).items).toEqual(page.items);
    const merges = { kind: "merges", contact: "42" };
    await expect(profileActivity(deps, { ...target, ...second }, merges)).rejects.toThrow();
    const mergePage = await profileActivity(deps, target, merges);
    expect(mergePage).toEqual({ items: [{ id: "72", role: "lead", at: 1234567 }], next: "k+/==" });
    expect((await profileActivity(deps, target, { ...merges, after: mergePage.next })).next).toBeNull();
    note.body = "x".repeat(8001);
    await expect(
      reviewOperation(deps, actor, intent({ kind: "profileNoteDelete", contact: "42", company: "biz", id: "456" })),
    ).rejects.toThrow();
    note.body = "<p>Reading &amp; math</p><p>Level 1</p>";
    const action = { kind: "profileNoteDelete", contact: "42", company: "biz", id: "456" };
    const req = intent(action);
    await expect(reviewOperation(deps, second, req)).rejects.toThrow();
    await expect(reviewOperation(deps, actor, intent({ ...action, company: undefined }))).rejects.toThrow();
    const review = await reviewOperation(deps, actor, req);
    expect(review.impact?.excerpt).toBe("Reading & math\nLevel 1");
    note.body = "<p>Updated</p>";
    await expect(executeOperation(deps, actor, req, review.confirmation)).rejects.toThrow();
    const next = intent(action);
    const again = await reviewOperation(deps, actor, next);
    linked = false;
    await expect(executeOperation(deps, actor, next, again.confirmation)).rejects.toThrow();
    expect(writes).toBe(0);
    linked = true;
    const last = intent(action);
    const ready = await reviewOperation(deps, actor, last);
    expect((await executeOperation(deps, actor, last, ready.confirmation)).state).toBe("done");
    expect((await executeOperation(deps, actor, last, ready.confirmation)).state).toBe("done");
    expect(writes).toBe(1);
  } finally {
    await f.close();
  }
});

test("company controls check contact membership, existing keys, name changes and the relationship after each edit", async () => {
  const f = await supportFixture();
  const { deps, actor, second } = f;
  try {
    giveRights(f);
    let attached = false;
    let created = false;
    const co = { id: "acd", company_id: "order", name: "Example", updated_at: 12 };
    const writes: string[] = [];
    intercept(f, (path, method, body) => {
      if (path === "/companies/search") return Response.json({ data: [] });
      if (path === "/companies" && method === "GET")
        return created ? Response.json(co) : new Response(null, { status: 404 });
      if (path === "/companies" && method === "POST") {
        expect(body).toEqual({ name: "Example", company_id: "order" });
        created = true;
        writes.push("create");
        return Response.json(co);
      }
      if (path === "/companies/acd") {
        if (method === "PUT") {
          Object.assign(co, body);
          writes.push("edit");
        }
        return Response.json(co);
      }
      if (path === "/contacts/42/companies") {
        if (method === "GET") return Response.json({ data: attached ? [co] : [] });
        expect(body).toEqual({ id: "acd" });
        attached = true;
        writes.push("attach");
        return Response.json(co);
      }
      if (path === "/contacts/42/companies/acd" && method === "DELETE") {
        attached = false;
        writes.push("detach");
        return Response.json(co);
      }
    });
    await start(f);
    const create = intent({ kind: "companyCreate", name: "Example", key: "order", contact: "42" });
    const target = { ...actor, externalId: "101", version: 1 };
    await expect(reviewOperation(deps, second, create)).rejects.toThrow();
    await expect(resources(deps, { ...target, userId: second.userId }, "companies", "order")).rejects.toThrow();
    const run = async (req: ReturnType<typeof intent>) => {
      const preview = await reviewOperation(deps, actor, req);
      expect((await executeOperation(deps, actor, req, preview.confirmation)).state).toBe("done");
    };
    await run(create);
    await expect(reviewOperation(deps, actor, intent(create.action))).rejects.toThrow();
    expect((await resources(deps, target, "companies", "order")).value).toMatchObject([{ id: "acd", name: "Example" }]);
    const change = { kind: "companyEdit", name: "New name", id: "acd", contact: "42", size: 17 };
    const link = { kind: "companyLink", contact: "42", id: "acd", remove: false };
    await expect(reviewOperation(deps, actor, intent(change))).rejects.toThrow();
    await expect(reviewOperation(deps, actor, intent({ ...link, contact: "43" }))).rejects.toThrow();
    await run(intent(link));
    for (const website of ["bad address", "http://a:b@example.com", "javascript:window.close()"])
      await expect(reviewOperation(deps, actor, intent({ ...change, website }))).rejects.toThrow();
    const req = intent(change);
    const preview = await reviewOperation(deps, actor, req);
    expect(preview.impact?.before?.name).toBe("Example");
    co.updated_at++;
    await expect(executeOperation(deps, actor, req, preview.confirmation)).rejects.toThrow();
    await run(req);
    await run(intent({ ...link, remove: true }));
    expect(writes).toEqual(["create", "attach", "edit", "detach"]);
  } finally {
    await f.close();
  }
});

test("ticket type and field changes review the account-wide effect and read back the actual schema", async () => {
  const f = await supportFixture();
  const { deps, actor, second } = f;
  try {
    giveRights(f);
    const fields: Record<string, unknown>[] = [{ name: "_default_title_", id: "1", default: true }];
    const type = {
      id: "3",
      name: "Original",
      category: "Customer",
      description: "",
      ticket_type_attributes: { data: fields },
      updated_at: 14,
    };
    let created = false;
    const writes: string[] = [];
    intercept(f, (path, method, body) => {
      if (path === "/ticket_types" && method === "GET") return Response.json({ data: created ? [type] : [] });
      if (path === "/ticket_types/3" && method === "GET") return Response.json(type);
      if (!path.startsWith("/ticket_types")) return;
      writes.push(method + " " + path);
      if (path.endsWith("/attributes")) {
        expect(body.list_items).toBe("Apple,Plum");
        const attr = { id: "f1", ...body };
        fields.push(attr);
        return Response.json(attr);
      }
      if (path.endsWith("/attributes/f1")) return Response.json(Object.assign(fields[1] ?? {}, body));
      created = true;
      return Response.json(Object.assign(type, body));
    });
    await start(f);
    const run = async (action: object) => {
      const req = intent(action);
      await expect(reviewOperation(deps, second, req)).rejects.toThrow();
      const p = await reviewOperation(deps, actor, req);
      expect((await executeOperation(deps, actor, req, p.confirmation)).state).toBe("done");
    };
    await run({ kind: "typeCreate", name: "Orders", category: "Customer" });
    await run({ kind: "typeEdit", typeId: "3", name: "Delivery", description: "Shipping" });
    const field = { kind: "fieldCreate", typeId: "3", name: "Fruit", required: true, visible: false, dataType: "list" };
    await expect(reviewOperation(deps, actor, intent(field))).rejects.toThrow();
    await run({ ...field, choices: ["Apple", "Plum"] });
    const update = { kind: "fieldEdit", typeId: "3", id: "f1", name: "Fruit", visible: true, required: false };
    await expect(reviewOperation(deps, actor, intent({ ...update, id: "1", name: "Overwrite" }))).rejects.toThrow();
    const req = intent(update);
    const preview = await reviewOperation(deps, actor, req);
    expect(preview.impact?.before).toMatchObject({ visible: false, required: true });
    type.updated_at++;
    await expect(executeOperation(deps, actor, req, preview.confirmation)).rejects.toThrow();
    await run(update);
    await run({ ...update, archive: true });
    expect(writes).toEqual([
      "POST /ticket_types",
      "PUT /ticket_types/3",
      "POST /ticket_types/3/attributes",
      "PUT /ticket_types/3/attributes/f1",
      "PUT /ticket_types/3/attributes/f1",
    ]);
  } finally {
    await f.close();
  }
});
