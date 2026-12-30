import { expect, test } from "bun:test";
import { ApiError } from "@agenteschat/client";
import { caseId, inboxId, sampleSupport } from "../../../web/test/fakes/support";
import { on, press, pressable, pull, show, submit, swipeBack, tell, type } from "../render";

const { SupportScreen } = await import("../../src/features/support/SupportScreen");
test("library searches use the keyboard, explain empty results and never search for a blank article", async () => {
  let fake!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} externalId={caseId} />, {
    server(api) {
      fake = sampleSupport(api);
    },
  });
  await press("Macros");
  expect(on().getByText("Greeting")).toBeTruthy();
  await type("Search macros", "  missing  ");
  await submit("Search macros");
  expect(fake.searches.at(-1)).toEqual({ source: "macros", query: "missing" });
  expect(on().getByText("No macros found.")).toBeTruthy();
  await type("Search macros", "");
  expect(on().getByText("Greeting")).toBeTruthy();
  await press("Help articles");
  expect(on().getByText(/Enter a topic/)).toBeTruthy();
  await type("Search help articles", "  ");
  await submit("Search help articles");
  expect(fake.searches.some((s) => s.source === "articles")).toBe(false);
  await type("Search help articles", "  receipt ");
  await press("Search");
  expect(on().getByText("Finding your receipt")).toBeTruthy();
  expect(pressable("Open article")).toBeTruthy();
  await type("Search help articles", "");
  expect(on().queryByText("Finding your receipt")).toBeNull();
  expect(fake.searches.filter((s) => s.source === "articles")).toEqual([{ source: "articles", query: "receipt" }]);
});

test("adding an article keeps an unfinished reply and does not copy the internal note", async () => {
  const calls = await start();
  await type("Reply", "Here are the instructions.");
  await press("Destination");
  await press("Internal note");
  await type("Internal note", "Private follow-up");
  await press("Help articles");
  await type("Search help articles", "receipt");
  await submit("Search help articles");
  await press("Preview");
  expect(on().getByText("Finding your receipt https://example.org/receipt")).toBeTruthy();
  await press("Add to my reply");
  expect(
    on().getByDisplayValue(/Here are the instructions\.\s+Finding your receipt https:\/\/example.org\/receipt/),
  ).toBeTruthy();
  await press("Destination");
  await press("Internal note");
  expect(on().getByDisplayValue("Private follow-up")).toBeTruthy();
  expect(calls.some((c) => c.path === "review" || c.path === "execute")).toBe(false);
});

test("an operator can read a change at a glance and expand its full values on a phone", async () => {
  const after = "We need the course completion date before this request can proceed.";
  await show(<SupportScreen account={inboxId} externalId={caseId} />, {
    server(api) {
      const fake = sampleSupport(api);
      fake.parts.push({
        id: "21",
        type: "conversation_attribute_updated_by_admin",
        role: "admin",
        authorId: "5",
        author: "Sam",
        at: 1710286200,
        ai: false,
        changed: null,
        redacted: false,
        body: "",
        attachments: [],
        translations: {},
        change: { kind: "field", field: "Next step", before: "Verify receipt", after },
      });
    },
  });
  expect(on().getByText(/Verify receipt → We need the course/)).toBeTruthy();
  expect(on().queryByText(after)).toBeNull();
  await press(/Sam · Next step/);
  expect(on().getByText(after)).toBeTruthy();
  expect(on().getByText("Before")).toBeTruthy();
});

test("a phone identifies replies, folds routing activity and opens the selected case's data in Details", async () => {
  let fake!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} externalId={caseId} />, {
    server(api) {
      fake = sampleSupport(api);
      const bot = {
        role: "bot",
        authorId: "55",
        author: "Nova",
        ai: true,
        at: 1710286200,
        changed: null,
        redacted: false,
        body: "",
        attachments: [],
        translations: {},
      };
      fake.parts.push(
        { ...bot, id: "assign", type: "default_assignment" },
        { ...bot, id: "detected", type: "language_detection_details" },
        { ...bot, id: "reply", type: "sent", body: "I can help with the receipt." },
      );
      fake.related.push(
        { externalId: "ticket:83", kind: "ticket", title: "Invoice", state: "submitted", version: 1, linked: true },
        {
          externalId: "300",
          kind: "conversation",
          title: "Reset my progress",
          state: "open",
          version: 1,
          contact: true,
        },
      );
      fake.panel(async () => ({
        entry: "receipt_summary",
        html: "<p>Embedded app</p>",
        input: {},
        result: { content: "", data: { student: "Lee", payment_status: "Paid" } },
      }));
    },
  });
  expect(on().getByText(/Nova · Bot reply/)).toBeTruthy();
  expect(on().getByText("I can help with the receipt.")).toBeTruthy();
  expect(on().queryByText(/Language detected/)).toBeNull();
  await press(/Activity in Intercom · 2/);
  expect(on().getByText(/Language detected/)).toBeTruthy();
  expect(fake.calls.some((c) => c.path === "panels/open")).toBe(false);
  await press("Details");
  expect(await on().findByText("Paid")).toBeTruthy();
  expect(on().getByText("Payment status")).toBeTruthy();
  expect(on().getByText(/Linked in Intercom/i)).toBeTruthy();
  expect(on().getByText(/Other Intercom cases for this contact/i)).toBeTruthy();
  await press("Receipts");
  expect(on().queryByText("Paid")).toBeNull();
  await press("Reset my progress");
  expect(on().getAllByText(/Reset my progress/).length).toBeGreaterThan(0);
  expect(fake.calls.some((c) => c.path === "panels/review")).toBe(false);
});

test("the mobile case identifies an overdue resolution even when there is no reply deadline", async () => {
  await show(<SupportScreen account={inboxId} externalId={caseId} />, {
    server(api) {
      const row = sampleSupport(api).rows[0];
      if (!row) throw Error("Missing conversation");
      row.resolutionDueAt = "2024-03-12T21:30:00Z";
      row.waiting = null;
    },
  });
  expect(on().getByText(/Overdue · Resolution due ·/)).toBeTruthy();
  expect(on().queryByText(/Reply deadline/)).toBeNull();
});

async function start(direct = true) {
  const calls: ReturnType<typeof sampleSupport>["calls"][] = [];
  await show(<SupportScreen account={inboxId} externalId={direct ? caseId : undefined} />, {
    server(api) {
      calls.push(sampleSupport(api).calls);
    },
  });
  if (!calls[0]) throw Error("Missing support fixture");
  return calls[0];
}
test("with large type on a small phone, back leaves a picker or review before leaving a case", async () => {
  let fake!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} externalId={caseId} />, {
    width: 320,
    height: 568,
    fontScale: 2.3,
    server(api) {
      fake = sampleSupport(api);
    },
  });
  await type("Reply", "This is still a draft.");
  await press("Destination");
  expect(pressable(/^Internal note, Internal to Intercom/)).toBeTruthy();
  await swipeBack();
  expect(on().getByDisplayValue("This is still a draft.")).toBeTruthy();
  await press("Review reply");
  expect(pressable(/^Send to customer/)).toBeTruthy();
  await swipeBack();
  expect(pressable(/^Send to customer/)).toBeFalsy();
  expect(on().getByDisplayValue("This is still a draft.")).toBeTruthy();
  await press("Details");
  await swipeBack();
  expect(pressable("Review reply")).toBeTruthy();
  await press("Details");
  await press("Back");
  expect(pressable("Review reply")).toBeTruthy();
  expect(pressable("Back")).toBeTruthy();
  await swipeBack();
  expect(pressable(/^Filters · Open/)).toBeTruthy();
  expect(pressable("Back")).toBeFalsy();
  expect(fake.calls.some((v) => v.path === "execute")).toBe(false);
});
test("a phone reply is reviewed against the exact account before reaching the customer", async () => {
  const calls = await start();
  await type("Reply", "A copy is in your receipts.");
  await press("Review reply");
  expect(on().getByText("A copy is in your receipts.")).toBeTruthy();
  expect(on().getByText("Mira (ID 6)")).toBeTruthy();
  expect(calls.some((v) => v.path === "execute")).toBe(false);
  await press("Send to customer");
  expect(calls.filter((v) => v.path === "execute").map((v) => v.connection)).toEqual([inboxId]);
});
test("the phone review identifies the selected customer and keeps the draft on cancel", async () => {
  let server!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} />, {
    server(api) {
      server = sampleSupport(api);
      const row = server.rows[0];
      if (!row) throw Error("Missing support case");
      server.rows.push({
        ...row,
        externalId: "455",
        title: "Download a certificate",
        customer: "Lea Santos",
        unread: true,
      });
    },
  });
  await press(/Lea Santos/);
  await type("Reply", "Here is how to download a certificate.");
  await press("Review reply");
  expect(on().getByText("Recipients")).toBeTruthy();
  expect(on().getByText(/Customer · Lea Santos/)).toBeTruthy();
  expect(on().getByText(/455 · Download a certificate · School/)).toBeTruthy();
  expect(on().queryByText(/options · \[\]/)).toBeNull();
  expect(on().queryByText(/Customer · Jas/)).toBeNull();
  await press("Cancel");
  expect(on().getByDisplayValue("Here is how to download a certificate.")).toBeTruthy();
  expect(server.calls.some((v) => v.path === "execute")).toBe(false);
});
test("a phone can search history without a query, validate the range and hide unauthorized email filters", async () => {
  let fake!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} />, {
    server(api) {
      fake = sampleSupport(api);
      if (!fake.account.policy) throw Error();
      fake.account.policy.deskRole = "operator";
      fake.account.policy.rights = ["olderHistory"];
      fake.account.historyDays = 90;
    },
  });
  await press("Search older history");
  await press("Filters");
  expect(on().queryByText("Exact email of the original sender")).toBeNull();
  expect(on().getByText("All dates")).toBeTruthy();
  await type(/From.*YYYY-MM-DD/, "2025-02-29");
  expect(on().getByText(/Check the dates/)).toBeTruthy();
  await type(/From.*YYYY-MM-DD/, "2025-02-28");
  expect(on().getByText("Custom dates")).toBeTruthy();
  expect(fake.calls.some((c) => c.path === "archive")).toBe(false);
  await press("Search Intercom");
  expect(fake.calls.find((c) => c.path === "archive")?.json).toMatchObject({
    from: new Date("2025-02-28T00:00:00").toISOString(),
    term: "",
  });
  expect(on().getByText(/No cases match/)).toBeTruthy();
});
test("a phone requests team time only when expanded and keeps ongoing intervals out of the total", async () => {
  let f!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} externalId={caseId} />, {
    server(api) {
      f = sampleSupport(api);
      if (!f.account.policy) throw Error();
      f.account.policy.deskRole = "supervisor";
      f.account.policy.rights = ["teamReports"];
    },
  });
  await press("Details");
  expect(f.calls.some((c) => c.path === "handling")).toBe(false);
  await press("Active time by team");
  expect(on().getByText(/Total for completed periods.*8 min/)).toBeTruthy();
  expect(on().getByText(/Help.*In progress/)).toBeTruthy();
  await press("Active time by team");
  expect(on().queryByText(/Total for completed periods/)).toBeNull();
});
test("phone profile activity loads only on request and does not offer deletion to a note writer", async () => {
  let f!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} externalId={caseId} />, {
    server(api) {
      f = sampleSupport(api);
      if (!f.account.policy) throw Error();
      f.account.policy.deskRole = "supervisor";
      f.account.policy.rights = ["writeProfileNotes"];
      f.account.includeContacts = true;
      f.account.dataFields = ["notes"];
    },
  });
  await press("Details");
  expect(f.calls.some((v) => v.path === "profile-activity")).toBe(false);
  await press("Contact notes");
  expect(on().getByText("Call in the afternoon")).toBeTruthy();
  expect(pressable("Review deletion")).toBeNull();
  await press("Show older entries");
  expect(on().getByText("Earlier note")).toBeTruthy();
  await press("Contact notes");
  expect(on().queryByText("Earlier note")).toBeNull();
});
test("a profile note on a phone has a distinct audience and cannot trigger delivery", async () => {
  let f!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} externalId={caseId} />, {
    server(api) {
      f = sampleSupport(api);
      if (!f.account.policy) throw Error();
      f.account.policy.deskRole = "supervisor";
      f.account.policy.rights = ["writeProfileNotes"];
      f.account.includeContacts = true;
      f.account.dataFields = ["notes"];
    },
  });
  await press("Actions");
  await press("Supervisor tools");
  expect(pressable("Delete contact")).toBeNull();
  expect(pressable("Add a company note")).toBeNull();
  await press("Add a contact note");
  await type("Internal note", "Internal profile detail");
  await press("Review");
  expect(on().getByText("Internal profile detail")).toBeTruthy();
  expect(pressable("Send to customer")).toBeNull();
  await press("Cancel");
  expect(f.calls.some((v) => v.path === "execute")).toBe(false);
});
test("phone supervisor checks the impact first and can leave without blocking the contact", async () => {
  let fake!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} externalId={caseId} />, {
    server(api) {
      fake = sampleSupport(api);
      if (!fake.account.policy) throw Error("Missing policy");
      fake.account.policy.deskRole = "supervisor";
      fake.account.policy.rights = ["blockContacts"];
      fake.account.includeContacts = true;
    },
  });
  await press("Actions");
  await press("Supervisor tools");
  expect(pressable("Remove message content")).toBeNull();
  expect(pressable("All actions")).toBeTruthy();
  await press("Block contact");
  expect(pressable("Choose another action")).toBeTruthy();
  await press("Review");
  expect(on().getByText("Jas Student · 99")).toBeTruthy();
  const submit = () => on().getByRole("button", { name: "Block contact" });
  expect(submit().getAttribute("aria-disabled")).toBe("true");
  await press(/checked the affected records/);
  expect(submit().getAttribute("aria-disabled")).not.toBe("true");
  await press("Cancel");
  expect(fake.calls.some((c) => c.path === "execute")).toBe(false);
});
test("a phone formats a line as plain text without changing the action or sending", async () => {
  const calls = await start();
  await type("Reply", "My first point");
  await press("Formatting");
  expect(pressable("Bold")).toBeNull();
  await press("Bulleted list");
  expect(on().getAllByText("• My first point").length).toBeGreaterThan(0);
  await swipeBack();
  expect(on().getByDisplayValue("• My first point")).toBeTruthy();
  expect(calls.some((c) => c.path === "execute")).toBe(false);
});
test("a phone note names its internal audience and excludes the customer from its review", async () => {
  const calls = await start();
  await type("Reply", "Not part of this note");
  await press("Destination");
  await press(/^Internal note,/);
  expect(on().queryByDisplayValue("Not part of this note")).toBeNull();
  await type("Internal note", "Check in the billing panel.");
  await press("Review note");
  expect(on().getByText("Internal to Intercom teammates")).toBeTruthy();
  expect(on().queryByText(/Recipients|Jas|Not part of this note/)).toBeNull();
  expect(pressable(/^Add internal note/)).toBeTruthy();
  expect(pressable(/^Send to customer/)).toBeFalsy();
  expect(calls.some((v) => v.path === "execute")).toBe(false);
});
test("phone navigation keeps a pending reply away from team chat and other cases", async () => {
  const calls = await start(false);
  await press(/Missing course receipt/);
  await type("Reply", "First case only");
  await press("Destination");
  await press(/^Team chat,/);
  await type("Team chat", "Check the purchase first");
  await press("Post in team chat");
  await press("Reply in thread");
  await type("Team chat", "I checked the receipt");
  expect(pressable("Cancel")).toBeTruthy();
  await press("Post in team chat");
  const posts = calls
    .map((v) => v.json as { kind?: string; id?: string; parent?: string })
    .filter((v) => v?.kind === "chat");
  expect(posts).toHaveLength(2);
  expect(posts[0]?.id).toBeTruthy();
  expect(posts[1]?.parent).toBe(posts[0]?.id);
  expect(calls.some((v) => v.path === "review" || v.path === "execute")).toBe(false);
  await press("Inbox");
  await press(/Reset my progress/);
  expect(on().queryByDisplayValue("First case only")).toBeNull();
  expect(pressable("Post in team chat")).toBeFalsy();
  await press("Inbox");
  await press(/Missing course receipt/);
  await type("Team chat", "Internal note after reopening");
  expect(pressable("Post in team chat")).toBeTruthy();
  expect(on().queryByDisplayValue("First case only")).toBeNull();
  await press("Destination");
  await press(/^Reply,/);
  expect(on().getByDisplayValue("First case only")).toBeTruthy();
  expect(calls.some((v) => v.path === "execute")).toBe(false);
});

test("a newer case cancels a phone review without sending or losing the pending reply", async () => {
  let server!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} externalId={caseId} />, {
    server(api) {
      server = sampleSupport(api);
    },
  });
  await type("Reply", "Save this until I review the latest note.");
  await press("Review reply");
  expect(pressable(/^Send to customer/)).toBeTruthy();
  const row = server.rows.findIndex((r) => r.externalId === caseId);
  const original = server.rows[row];
  if (!original) throw Error("Missing case");
  server.rows[row] = { ...original, version: original.version + 1 };
  await pull();
  expect(pressable(/^Send to customer/)).toBeFalsy();
  expect(on().getByDisplayValue("Save this until I review the latest note.")).toBeTruthy();
  await press("Refresh conversation");
  expect(on().getByDisplayValue("Save this until I review the latest note.")).toBeTruthy();
  expect(server.calls.some((v) => v.path === "execute")).toBe(false);
});

test("sensitive permissions stay collapsed on phone and can be removed without revoking team access", async () => {
  let f!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} />, {
    server(api) {
      f = sampleSupport(api);
      if (!f.account.policy) throw Error("Missing policy");
      f.account.policy.deskRole = "supervisor";
      f.account.policy.rights = ["teamReports", "deleteContacts"];
    },
  });
  await press("School");
  await press("Support settings");
  await press(/Support settings/);
  await press("Access");
  expect(pressable("Delete contacts permanently")).toBeNull();
  await press(/Sensitive actions · 1\//);
  expect(on().getByText(/Select only what this supervisor needs/)).toBeTruthy();
  await press("Delete contacts permanently");
  await press(/Sensitive actions · 0\//);
  await press("Preview");
  expect(f.calls.find((v) => v.connection === "preview")?.json).toMatchObject({
    settings: { mappings: [{ rights: ["teamReports"] }] },
  });
  expect(f.calls.some((v) => v.connection === "apply")).toBe(false);
});
test("a phone admin reviews a conversation-only policy and 300 attempts without applying it", async () => {
  let f!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} />, {
    server(api) {
      f = sampleSupport(api);
      const settings = f.account.admin?.settings;
      if (!settings || !f.account.policy) throw Error("Missing policy");
      settings.assistantId = inboxId;
      settings.autoDraftFor = f.account.policy.userId;
    },
  });
  await press("School");
  await press("Support settings");
  await press(/Limit changes to individual conversations/);
  await press(/Support settings/);
  await press("Access");
  await press(/Daily attempt limit/);
  await press("300");
  await press("Preview");
  expect(f.calls.find((c) => c.connection === "preview")?.json).toMatchObject({
    settings: { writes: true, conversationActionsOnly: true, draftDailyLimit: 300 },
  });
  expect(on().getByText(/Daily attempt limit.*300/)).toBeTruthy();
  expect(on().getByText(/Inboxes.*Help, Unassigned/)).toBeTruthy();
  expect(on().getAllByText(/Visible sender.*Mira/)).toHaveLength(2);
  await press("Cancel");
  expect(f.calls.some((c) => c.connection === "apply")).toBe(false);
});

test("a phone operator can discuss a read-only customer ticket only with the team", async () => {
  await show(<SupportScreen account={inboxId} externalId={caseId} />, {
    server(api) {
      const f = sampleSupport(api);
      f.account.conversationActionsOnly = true;
      const row = f.rows[0];
      if (!row) throw Error("Missing ticket");
      row.kind = "ticket";
      row.ticket = { number: "123", category: "Customer", type: "Help", state: "Open" };
    },
  });
  expect(pressable(/Review reply/)).toBeFalsy();
  await press("Destination");
  expect(pressable(/^Internal note/)).toBeFalsy();
  expect(pressable(/^Reply/)).toBeFalsy();
  await press(/^Team chat,/);
  await type("Team chat", "Check the student's receipt.");
  expect(pressable("Post in team chat")).toBeTruthy();
});

test("a phone operator without reply access can inspect a suggestion but cannot move it into a reply", async () => {
  await show(<SupportScreen account={inboxId} externalId={caseId} />, {
    server(api) {
      const f = sampleSupport(api);
      f.work.suggestion = { name: "Assistant", at: new Date().toISOString(), text: "Check your receipt." };
      const account = f.account;
      if (!account?.policy) throw Error("Missing policy");
      account.canWrite = false;
      account.policy.grants = ["read", "assist", "chat"];
    },
  });
  await press("Review AI draft");
  expect(on().getByText("Check your receipt.")).toBeTruthy();
  expect(pressable("Replace the reply draft")).toBeFalsy();
  expect(pressable("Use in my reply")).toBeFalsy();
  await press("Close");
  await press("Team chat");
  expect(on().queryByDisplayValue("Check your receipt.")).toBeNull();
});

test("the phone reuses recent histories, keeps the cases separate and reloads collaboration", async () => {
  const calls = await start(false);
  await press(/Missing course receipt/);
  await type("Reply", "Only for the receipt");
  await press("Inbox");
  await press(/Reset my progress/);
  expect(on().queryByDisplayValue("Only for the receipt")).toBeNull();
  await press("Inbox");
  await press(/Missing course receipt/);
  expect(on().getByDisplayValue("Only for the receipt")).toBeTruthy();
  expect(calls.filter((c) => c.path === "detail")).toHaveLength(2);
  expect(calls.filter((c) => c.path === "queue")).toHaveLength(1);
  expect(calls.filter((c) => c.path === "work" && !c.json)).toHaveLength(3);
  expect(calls.some((c) => ["current", "read", "execute"].includes(c.path))).toBe(false);
});

test("a phone opens the history immediately and lets the operator type only after the saved draft arrives", async () => {
  const pending = Promise.withResolvers<void>();
  let f!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} externalId={caseId} />, {
    server(api) {
      f = sampleSupport(api);
      f.work.own.push({
        kind: "draft",
        actor: "operator",
        at: new Date().toISOString(),
        key: "reply",
        data: { text: "Saved on another device", revision: "rev" },
      });
      const request = api.supportDesk;
      api.supportDesk = async (...args) => {
        if (args[1][1] === "work" && !args[2]?.json) await pending.promise;
        return request(...args);
      };
    },
  });
  expect(on().getAllByText(/Missing course receipt/).length).toBeGreaterThan(0);
  expect(pressable("Review reply")).toBeFalsy();
  await expect(type("Reply", "Premature edit")).rejects.toThrow("the field named Reply is off");
  await tell(() => pending.resolve());
  expect(on().getByDisplayValue("Saved on another device")).toBeTruthy();
  await type("Reply", "Updated after opening");
  expect(pressable("Review reply")).toBeTruthy();
  expect(f.calls.some((v) => v.path === "review" || v.path === "execute")).toBe(false);
});

test("the phone blocks unresolved placeholders without changing internal chat", async () => {
  const calls = await start();
  await type("Reply", "Hello {{user.first_name}}");
  expect(on().getByText("Replace the remaining template fields")).toBeTruthy();
  await type("Reply", "Hello there");
  expect(on().queryByText("Replace the remaining template fields")).toBeNull();
  await press("Review reply");
  expect(calls.filter((c) => c.path === "review")).toHaveLength(1);
  expect(calls.some((c) => c.path === "execute")).toBe(false);
});

test("a phone operator sets availability and gets a personal report without a team request", async () => {
  let f!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} />, {
    server(api) {
      f = sampleSupport(api);
      f.enableRouting();
    },
  });
  await press("School");
  await press("My availability");
  await press("Save");
  expect(f.calls.some((v) => v.path === "availability")).toBe(true);
  await press("Dashboard");
  expect(on().getByText("My activity")).toBeTruthy();
  expect(f.calls.some((v) => v.path === "workload" || v.path === "execute")).toBe(false);
});

test("a phone opens only an explicitly chosen extra read without executing the HTML", async () => {
  let reads = 0;
  await show(<SupportScreen account={inboxId} externalId={caseId} />, {
    server(api) {
      const f = sampleSupport(api);
      f.panel(async () => ({
        entry: "receipt_summary",
        input: {},
        html: "<b>Not native</b>",
        result: {
          content: "",
          data:
            ++reads === 1
              ? {
                  student: "Ali",
                  payments: "Matrícula",
                  certificates: "Wait",
                  progress: 0,
                  access: false,
                  licenses: "Active",
                }
              : { lesson: "Cell biology" },
        },
      }));
      f.panels[0]?.tools.push({ name: "list_lessons", mode: "read", label: "More lessons", fields: ["contact"] });
    },
  });
  await press("Details");
  expect(await on().findByText("Ali")).toBeTruthy();
  await type("Find a field or value", "matricula");
  expect(on().getByText("Matrícula")).toBeTruthy();
  expect(on().queryByText("Ali")).toBeNull();
  expect(reads).toBe(1);
  await press("More lessons");
  expect(await on().findByText("Cell biology")).toBeTruthy();
  expect(on().queryByText(/Not native/)).toBeNull();
  await press("Close details");
  expect(on().queryByText("Cell biology")).toBeNull();
  expect(reads).toBe(2);
});
test("the mobile profile explains multiple linked contacts in the UI language and does not request data", async () => {
  let fake!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} externalId={caseId} />, {
    server(api) {
      fake = sampleSupport(api);
      fake.panel(async () => {
        throw Error("Must not request an ambiguous match");
      });
      fake.contacts.push("77");
      const panel = fake.panels[0];
      if (!panel?.tools[0]) throw Error();
      panel.name = "Ficha del estudiante";
      panel.tools[0].fields = ["email", "external"];
    },
  });
  await press("Details");
  expect(await on().findByText("Student profile")).toBeTruthy();
  expect(on().getByText(/Several contacts are linked/)).toBeTruthy();
  expect(fake.calls.some((c) => c.path === "panels/open")).toBe(false);
});

test("the phone explains a missing student ID and a timeout and can retry without a provider action", async () => {
  let reads = 0;
  let fake!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} externalId={caseId} />, {
    server(api) {
      fake = sampleSupport(api);
      fake.panel(async () => {
        reads++;
        if (reads === 1) throw new ApiError(400, "invalid_request", "internal diagnostic", { issue: "panelNoId" });
        if (reads === 2) throw new ApiError(504, "timeout", "internal diagnostic");
        return { entry: "receipt_summary", input: {}, result: { content: "", data: { student: "Sam" } } };
      });
      const panel = fake.panels[0];
      if (!panel?.tools[0]) throw Error();
      panel.name = "Ficha del estudiante";
      panel.tools[0].fields = ["external"];
    },
  });
  await press("Details");
  expect(await on().findByText(/contact has no external ID/)).toBeTruthy();
  expect(on().queryByText(/internal diagnostic/)).toBeNull();
  await press("Try again");
  expect(await on().findByText(/service took too long/)).toBeTruthy();
  await press("Try again");
  expect(await on().findByText("Sam")).toBeTruthy();
  expect(on().queryByText(/service took too long/)).toBeNull();
  expect(reads).toBe(3);
  expect(fake.calls.some((c) => c.path === "panels/review" || c.path === "execute")).toBe(false);
});

test("load more on a phone keeps the first page and removes a finished control", async () => {
  let fake!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} />, {
    server(api) {
      fake = sampleSupport(api);
      fake.paging.size = 1;
    },
  });
  await press("Load more");
  expect(fake.calls.filter((c) => c.path === "queue")).toHaveLength(2);
  expect(on().queryByText("Load more")).toBeNull();
  expect(on().getByText(/Reset my progress/)).toBeTruthy();
  expect(on().getByText(/Missing course receipt/)).toBeTruthy();
});

test("a phone supervisor can check the live load, choose a report period and expand a teammate", async () => {
  let fake!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} />, {
    server(api) {
      fake = sampleSupport(api);
      fake.enableReports();
    },
  });
  expect(fake.dayRequests).toEqual([]);
  await press("Dashboard");
  expect(on().getByText("Inbox now")).toBeTruthy();
  expect(on().getByText("63")).toBeTruthy();
  expect(on().getByLabelText("Open · 63")).toBeTruthy();
  expect(on().getByLabelText("Conversations · 927 · Past deadline · 26")).toBeTruthy();
  expect(on().getByLabelText("Median first reply · 14.3 min")).toBeTruthy();
  expect(on().getByText(/^76%/)).toBeTruthy();
  expect(pressable(/Mary QA/)?.getAttribute("aria-expanded")).toBe("false");
  await press("Mary QA");
  expect(pressable(/Mary QA/)?.getAttribute("aria-expanded")).toBe("true");
  expect(on().getByText(/Replies 12/)).toBeTruthy();
  expect(fake.calls.some((c) => c.path === "team-metrics")).toBe(false);
  await press("Explore the period");
  expect(on().getByText(/Each conversation appears once/)).toBeTruthy();
  await press("Live activity in Intercom");
  expect(on().getByText(/Idle 3/)).toBeTruthy();
  expect(fake.calls.filter((c) => c.path === "team-metrics")).toHaveLength(1);
  await press("7 days");
  expect(fake.dayRequests).toEqual([30, 7]);
  expect(fake.calls.filter((c) => c.path === "workload")).toHaveLength(1);
});

test("a phone back gesture or explicit cancellation protects an unsent new message", async () => {
  let fake!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} />, {
    server(api) {
      fake = sampleSupport(api);
      fake.enableRouting();
      Object.assign(fake.account.policy ?? {}, { rights: ["startConversation"] });
    },
  });
  await press("New conversation");
  await swipeBack();
  await press("New conversation");
  await type("Subject", "Still editing");
  await swipeBack();
  await press("Keep editing");
  expect(on().getByDisplayValue("Still editing")).toBeTruthy();
  await press("Back");
  await press("Keep editing");
  expect(on().getByDisplayValue("Still editing")).toBeTruthy();
  expect(on().getByRole("button", { name: "Back" })).toBeTruthy();
  await press("Cancel");
  await press("Discard");
  await press("New conversation");
  expect(on().queryByDisplayValue("Still editing")).toBeNull();
  expect(fake.calls.some((v) => v.path === "execute")).toBe(false);
});
test("phone makes a separate email with just the selected text and no implicit deliveries", async () => {
  let f!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} externalId={caseId} />, {
    server(api) {
      f = sampleSupport(api);
      f.enableRouting();
      Object.assign(f.account.policy ?? {}, { rights: ["startConversation", "startEmail"] });
      f.account.dataFields = ["email"];
    },
  });
  await press("Use text in a new email");
  expect(on().getByDisplayValue("Where can I find a copy?")).toBeTruthy();
  await type("Find by name or email", "Jas");
  await press(await on().findByText(/Jas Student/));
  await type("Subject", "Example");
  await press("Review");
  await press("Cancel");
  expect(on().getByDisplayValue("Example")).toBeTruthy();
  expect(f.calls.some((c) => c.path === "execute")).toBe(false);
});
test("phone new message keeps its intended customer and content after backing out of a review", async () => {
  let f!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} />, {
    server(api) {
      f = sampleSupport(api);
      f.enableRouting();
      Object.assign(f.account.policy ?? {}, { rights: ["startConversation"] });
    },
  });
  await press("New conversation");
  await type("Find by name or email", "Jas");
  await press(await on().findByText(/Jas Student/));
  await type("Subject", "About class");
  await type("Message", "Updated class times");
  await press("Review");
  expect(on().getByText("Review changes")).toBeTruthy();
  await swipeBack();
  expect(on().getByDisplayValue("Updated class times")).toBeTruthy();
  expect(on().getByDisplayValue("About class")).toBeTruthy();
  expect(f.calls.some((v) => v.path === "execute")).toBe(false);
  await press("Review");
  await press(/Send to customer/);
  expect(f.calls.filter((v) => v.path === "execute")).toHaveLength(1);
  expect(on().queryByDisplayValue("Updated class times")).toBeNull();
});
test("a long list of teammates opens a searchable picker without applying filters until confirmed", async () => {
  let fake!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} />, {
    server(api) {
      fake = sampleSupport(api);
      fake.account.admins = Array.from({ length: 19 }, (_, i) => ({ id: String(i + 1), name: "Teammate " + (i + 1) }));
    },
  });
  const pages = () => fake.calls.filter((c) => c.path === "queue");
  await press(/^Filters/);
  await press(/^Teammates/);
  await type("Search", "Teammate 19");
  expect(on().queryByText("Teammate 12")).toBeNull();
  await press("Teammate 19");
  expect(pages()).toHaveLength(1);
  await press("Apply");
  expect(pages().at(-1)?.json).toMatchObject({ admin: "19" });
  await press(/^Filters/);
  await press(/^Teammates/);
  await press("All");
  expect(pressable(/^Teammates.*All/)).toBeTruthy();
  await press("Apply");
  await press(/^Filters/);
  expect(pressable(/^Teammates.*All/)).toBeTruthy();
  expect(pages()).toHaveLength(2);
});

test("mobile filters validate calendar dates locally and apply one queue request for the whole edit", async () => {
  const calls = await start(false);
  const pages = () => calls.filter((c) => c.path === "queue");
  expect(pages()).toHaveLength(1);
  await press(/^Filters/);
  await type(/From.*YYYY-MM-DD/, "2026-02-29");
  expect(on().getByText(/Check the dates/)).toBeTruthy();
  await type(/From.*YYYY-MM-DD/, "2026-02-28");
  await type(/Until.*YYYY-MM-DD/, "2026-02-27");
  expect(on().getByText(/Check the dates/)).toBeTruthy();
  await type(/Until.*YYYY-MM-DD/, "2026-03-01");
  expect(on().queryByText(/Check the dates/)).toBeNull();
  expect(pages()).toHaveLength(1);
  await press("Apply");
  expect(pages()).toHaveLength(2);
  expect(pages()[1]?.json).toMatchObject({
    after: new Date("2026-02-28T00:00:00").toISOString(),
    before: new Date("2026-03-01T23:59:59.999").toISOString(),
  });
});

test("a case opened on a phone without AI permission keeps the reply available and every AI entry hidden", async () => {
  let f!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} externalId={caseId} />, {
    server(api) {
      f = sampleSupport(api);
      const policy = f.account.policy;
      if (!policy) throw Error("Missing policy");
      policy.grants = policy.grants.filter((g) => g !== "assist");
      f.work.suggestion = { name: "Guide", text: "Suggested answer", at: new Date().toISOString() };
    },
  });
  await type("Reply", "Manual reply");
  expect(pressable("Review reply")).toBeTruthy();
  for (const name of ["AI help", "Write with AI", "Review AI draft", "Translate"]) {
    expect(pressable(name)).toBeFalsy();
  }
  expect(f.calls.some((c) => c.path === "assistant")).toBe(false);
});

test("after a phone AI error the operator can retry the same task without losing the reply or sending it", async () => {
  let f!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} externalId={caseId} />, {
    server(api) {
      f = sampleSupport(api);
      f.assistant(async () => {
        throw Error("Private failure detail");
      });
    },
  });
  await type("Reply", "Work in progress");
  await press("Write with AI");
  await press("Suggest a reply");
  expect(on().getByText(/Your draft is safe/)).toBeTruthy();
  expect(on().queryByText(/Private failure detail/)).toBeNull();
  f.assistant(async () => "A second attempt");
  await press("Try again");
  expect(on().getByText("A second attempt")).toBeTruthy();
  await press("Close");
  expect(on().getByDisplayValue("Work in progress")).toBeTruthy();
  const questions = f.calls.filter((c) => c.path === "assistant").map((c) => c.json);
  expect(questions).toHaveLength(2);
  expect(questions[1]).toEqual(questions[0]);
  expect(f.calls.some((c) => c.path === "review" || c.path === "execute")).toBe(false);
});

test("phone users can choose a tone before spending the first request on a reply", async () => {
  const calls = await start();
  await type("Reply", "Look in your email.");
  await press("Write with AI");
  await press("Improve my draft");
  await press("How should it sound?");
  await press("Warmer");
  expect(calls.some((c) => c.path === "assistant")).toBe(false);
  await press("Improve writing");
  expect(on().getByText("You can find your receipt in your inbox.")).toBeTruthy();
  expect(calls.filter((c) => c.path === "assistant").map((c) => c.json)).toEqual([
    {
      task: "improve",
      text: "Look in your email.",
      language: "Keep the language of the supplied text",
      shareContext: false,
      rewrite: "warmer",
    },
  ]);
  expect(calls.some((c) => c.path === "review" || c.path === "execute")).toBe(false);
});

test("phone AI helps with a reply without sending, and lets the operator undo the replacement", async () => {
  const calls = await start();
  await type("Reply", "Existing draft");
  await press("Write with AI");
  await press("Suggest a reply");
  expect(on().getByText("Here is how to find your receipt.")).toBeTruthy();
  expect(on(on().getByRole("dialog")).getByText("Existing draft")).toBeTruthy();
  await press("Replace the reply draft");
  expect(on().getByDisplayValue("Here is how to find your receipt.")).toBeTruthy();
  await press("Undo");
  expect(on().getByDisplayValue("Existing draft")).toBeTruthy();
  expect(calls.filter((v) => v.path === "assistant").map((v) => v.json)).toEqual([
    { task: "draft", text: "", language: "Match the language of the latest customer message", shareContext: true },
  ]);
  expect(calls.some((v) => v.path === "review" || v.path === "execute")).toBe(false);
});

test("phone AI offers examples in the editable fields and keeps long pasted questions intact", async () => {
  const calls = await start();
  await press("Write with AI");
  const question = on().getByRole("textbox", { name: "Ask a private question" });
  expect(question.getAttribute("placeholder")).toBe("What have we already tried?");
  expect(question.hasAttribute("maxlength")).toBe(false);
  const text = "x".repeat(25001);
  await type("Ask a private question", text);
  expect(on().getByDisplayValue(text)).toBeTruthy();
  expect(on().getByRole("button", { name: "Ask AI" }).getAttribute("aria-disabled")).toBe("true");
  await type("Ask a private question", "What information is missing?");
  expect(on().getByRole("button", { name: "Ask AI" }).getAttribute("aria-disabled")).not.toBe("true");
  await press("Add instructions");
  const guide = on().getByRole("textbox", { name: "What should the reply cover?" });
  expect(guide.getAttribute("placeholder")).toContain("ask for the purchase date");
  expect(on().queryByDisplayValue("What information is missing?")).toBeNull();
  expect(calls.some((v) => v.path === "assistant")).toBe(false);
  await press("Include this conversation");
  await type("What should the reply cover?", "Please ask for the purchase date.");
  await press("Suggest a reply");
  expect(calls.filter((v) => v.path === "assistant").map((v) => v.json)).toEqual([
    {
      task: "draft",
      text: "Please ask for the purchase date.",
      shareContext: false,
      language: "Keep the language of the supplied text",
    },
  ]);
});

test("phone AI keeps internal notes and private questions out of the public reply", async () => {
  const calls = await start();
  await press("Destination");
  await press(/^Internal note,/);
  await type("Internal note", "Private work");
  await press("AI help");
  await press("Summarize the case");
  expect(on().getByText(/For you only/)).toBeTruthy();
  expect(pressable("Use in my reply")).toBeFalsy();
  await press("More ways to help");
  await type("Ask a private question", "What else should I check?");
  await press("Ask AI");
  expect(on().getByText(/Ask for the date/)).toBeTruthy();
  await press("Close");
  expect(on().getByDisplayValue("Private work")).toBeTruthy();
  expect(calls.filter((v) => v.path === "assistant").map((v) => v.json)).toEqual([
    { task: "summarize", language: "en", text: "", shareContext: true },
    { task: "mention", language: "en", text: "What else should I check?", shareContext: true },
  ]);
});

test("mobile panel advice has a language and a clear audience before requesting any operation", async () => {
  let f!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} externalId={caseId} />, {
    server(api) {
      f = sampleSupport(api);
      f.panel(async () => ({ entry: "receipt_summary", input: {}, result: { content: "", data: { plan: "Free" } } }));
      f.panels[0]?.tools.push({ name: "resend", label: "Request a copy", fields: [], mode: "review" });
    },
  });
  await press("Details");
  await on().findByText("Free");
  await press(/Ask AI if this would help/);
  expect(f.calls.some((c) => c.path === "assistant")).toBe(false);
  await press("Ask AI");
  expect(on().getByText(/Check the purchase date/)).toBeTruthy();
  expect(f.calls.find((c) => c.path === "assistant")?.json).toEqual({
    task: "suggest",
    text: "",
    shareContext: true,
    language: "en",
    panel: { id: "sample", tool: "resend" },
  });
  expect(f.calls.some((c) => ["panels/review", "panels/decision", "review", "execute"].includes(c.path))).toBe(false);
});

test("translating a customer message on the phone shares only that message and keeps the result private", async () => {
  const calls = await start();
  await press("Translate");
  expect(on().getByDisplayValue("Where can I find a copy?")).toBeTruthy();
  expect(on().getByText("English")).toBeTruthy();
  await press("Translate into");
  await press("Español");
  await press("Translate");
  expect(on().getByText("¿Dónde puedo encontrar el recibo?")).toBeTruthy();
  expect(pressable("Use in my reply")).toBeFalsy();
  expect(calls.find((c) => c.path === "assistant")?.json).toEqual({
    task: "translate",
    text: "Where can I find a copy?",
    language: "es",
    shareContext: false,
  });
});
