import { afterEach, expect, test } from "bun:test";
import { ApiError } from "@agenteschat/client";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { createFakeApi, ORG_ID } from "./fake-api";
import { caseId, inbox2, inboxId, sampleSupport } from "./fakes/support";
import { renderApp, screen, settle, showIn } from "./render";

afterEach(() => cleanup());

const click = async (element: Element) => {
  await act(async () => fireEvent.click(element));
  await settle(3);
};
const button = async (name: string | RegExp, at = screen()) => click(await at.findByRole("button", { name }));
const edit = async (element: Element, value: string) => {
  await act(async () => fireEvent.change(element, { target: { value } }));
  await settle(2);
};
async function start(suffix = "", language: "en" | "es" = "en") {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  const app = await renderApp("/org/" + ORG_ID + "/support" + suffix, { api });
  await showIn(app.services, language);
  return { fake, app };
}
test("library searches explain how to find articles and return to the full macro list on clear", async () => {
  const { fake } = await start("?account=" + inboxId + "&case=" + caseId);
  const desk = screen();
  const room = within(await desk.findByRole("region", { name: "Conversation" }));
  await button("Macros", room);
  const macros = within(await desk.findByRole("dialog", { name: "Macros" }));
  expect(await macros.findByText("Greeting")).toBeTruthy();
  const term = macros.getByRole("searchbox", { name: "Search macros" });
  await edit(term, " missing ");
  await button("Search", macros);
  expect(await macros.findByText("No macros found.")).toBeTruthy();
  expect(fake.searches.at(-1)).toEqual({ source: "macros", query: "missing" });
  await edit(term, "");
  expect(await macros.findByText("Greeting")).toBeTruthy();
  await button("Back", macros);
  await act(async () => fireEvent.keyDown(room.getByRole("button", { name: "Actions" }), { key: "ArrowDown" }));
  await click(await desk.findByRole("menuitem", { name: "Help articles" }));
  const articles = within(await desk.findByRole("dialog", { name: "Help articles" }));
  expect(articles.getByText(/Enter a topic/)).toBeTruthy();
  const topic = articles.getByRole("searchbox", { name: "Search help articles" });
  expect(articles.getByRole("button", { name: "Search" }).hasAttribute("disabled")).toBe(true);
  await edit(topic, " no matches ");
  expect(fake.searches.some((s) => s.source === "articles")).toBe(false);
  const form = topic.closest("form");
  if (!form) throw Error("Missing search form");
  await act(async () => fireEvent.submit(form));
  expect(await articles.findByText("No help articles found.")).toBeTruthy();
  await edit(topic, "");
  expect(articles.getByText(/Enter a topic/)).toBeTruthy();
  expect(fake.searches.filter((s) => s.source === "articles")).toEqual([{ source: "articles", query: "no matches" }]);
});
test("a resolution deadline remains visible after the team has replied", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  const row = fake.rows[0];
  if (!row) throw Error("Missing conversation");
  row.resolutionDueAt = "2024-03-12T21:30:00Z";
  row.waiting = null;
  const app = await renderApp("/org/" + ORG_ID + "/support?account=" + inboxId + "&case=" + caseId, { api });
  await showIn(app.services, "en");
  const room = await screen().findByRole("region", { name: "Conversation" });
  expect(within(room).getByTitle(/^Resolution due · /).textContent).toContain("Overdue");
  expect(within(room).queryByTitle(/^Reply deadline · /)).toBeNull();
});

test("direct case opens the correct inbox and keeps the three drafts separate until explicit review", async () => {
  const { fake } = await start("?account=" + inboxId + "&case=" + caseId);
  const desk = screen();
  const reply = await desk.findByRole("textbox", { name: "Reply" });
  const status = desk.getByText("Saving draft");
  expect(status.hidden).toBe(true);
  await edit(reply, "For the customer");
  expect(desk.getByText("Saving draft")).toBe(status);
  expect(status.hidden).toBe(false);
  await button("Internal note");
  expect(desk.queryByRole("button", { name: "Review as a customer reply" })).toBeNull();
  await edit(await desk.findByRole("textbox", { name: "Internal note" }), "Private note");
  expect(desk.getByRole("button", { name: "Review as a customer reply" })).toBeTruthy();
  await button("Team chat");
  await edit(await desk.findByRole("textbox", { name: "Team chat" }), "Check locally");
  expect(fake.calls.filter((c) => c.path === "review" || c.path === "execute")).toHaveLength(0);
  await button("Reply");
  expect(((await desk.findByRole("textbox", { name: "Reply" })) as HTMLTextAreaElement).value).toBe("For the customer");
  await button("Review · Reply");
  const review = within(await desk.findByRole("dialog"));
  expect(review.getByText("For the customer")).toBeTruthy();
  expect(review.getByText("Mira (ID 6)")).toBeTruthy();
  expect(review.queryByText(/Private note|Check locally/)).toBeNull();
  expect(fake.calls.filter((c) => c.path === "execute")).toHaveLength(0);
  await button("Send to customer", review);
  expect(fake.calls.filter((c) => c.path === "execute")).toHaveLength(1);
  expect(desk.queryByRole("dialog")).toBeNull();
  expect(JSON.stringify(fake.calls.filter((c) => c.path === "execute"))).not.toContain("Check locally");
});

const target = "?account=" + inboxId + "&case=" + caseId;
test("case shortcuts respect editing and composition and workflow actions are reviewed", async () => {
  const { fake } = await start(target);
  const s = screen();
  const reply = await s.findByRole("textbox", { name: "Reply" });
  const key = async (element: Element, v: KeyboardEventInit) => {
    await act(async () => fireEvent.keyDown(element, v));
    await settle(2);
  };
  await key(reply, { key: "n" });
  await key(document.body, { key: "n", isComposing: true });
  expect(s.queryByRole("textbox", { name: "Reply" })).toBeTruthy();
  await key(document.body, { key: "n" });
  expect(await s.findByRole("textbox", { name: "Internal note" })).toBeTruthy();
  await key(document.body, { key: "y", ctrlKey: true, shiftKey: true });
  const confirm = await s.findByRole("dialog");
  expect(confirm.textContent).toContain("Close conversation");
  expect(fake.calls.filter((c) => c.path === "review")).toHaveLength(1);
  expect(fake.calls.some((c) => c.path === "execute")).toBe(false);
});
test("supervisors grant a sensitive right separately and keep their existing team and conversation permissions", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  if (!fake.account.policy) throw Error("Missing policy");
  fake.account.policy.deskRole = "supervisor";
  fake.account.policy.rights = ["teamReports", "tagCases"];
  const app = await renderApp("/org/" + ORG_ID + "/support?settings=1", { api });
  await showIn(app.services, "en");
  const s = screen();
  await button("Access");
  await click(await s.findByText(/^Sensitive actions · 0\//));
  expect(await s.findByText(/Select only what this supervisor needs/)).toBeTruthy();
  expect(s.getByRole("group", { name: "Sensitive actions" })).toBeTruthy();
  expect(s.queryByRole("searchbox", { name: "Sensitive actions" })).toBeNull();
  await click(await s.findByRole("checkbox", { name: "Create contacts" }));
  expect(s.getByText(/^Sensitive actions · 1\//)).toBeTruthy();
  await button("Preview");
  expect(fake.calls.find((v) => v.connection === "preview")?.json).toMatchObject({
    settings: { mappings: [{ rights: ["teamReports", "tagCases", "createContacts"] }] },
  });
  expect(fake.calls.some((v) => v.connection === "apply")).toBe(false);
});
test("settings renders operator permissions and waits for an explicit preview before changes", async () => {
  const { fake } = await start("?settings=1");
  const s = screen();
  const accounts = await s.findByText("Intercom accounts");
  expect(accounts.closest("details")?.open).toBe(false);
  await click(accounts);
  expect(s.getByRole("button", { name: "Connect another workspace" })).toBeTruthy();
  await click(accounts);
  await button("Access");
  expect(await s.findByText("Triage")).toBeTruthy();
  const fields = s.getAllByRole("combobox");
  expect(fields.length).toBeGreaterThan(0);
  for (const field of fields) expect(field.textContent?.trim()).toBeTruthy();
  await button("Preview");
  const preview = within(await s.findByRole("dialog"));
  expect(preview.getByText(/School/)).toBeTruthy();
  expect(fake.calls.some((c) => c.connection === "apply")).toBe(false);
  await button("Apply", preview);
  expect(fake.calls.filter((c) => c.connection === "apply")).toHaveLength(1);
});
test("an empty interface catalog explains which connection is missing and can be refreshed", async () => {
  const { fake } = await start("?settings=1");
  await button("Interfaces");
  const desk = screen();
  const panel = within(await desk.findByRole("region", { name: "Add interface" }));
  expect(panel.getByText(/connect a shared MCP server/)).toBeTruthy();
  expect(desk.queryByText(/Connect an Intercom workspace to start/)).toBeNull();
  const reads = () => fake.calls.filter((c) => c.path === "interfaces").length;
  const before = reads();
  await button("Refresh", panel);
  await waitFor(() => expect(reads()).toBe(before + 1));
  expect(fake.calls.some((c) => c.connection === "apply")).toBe(false);
});
test("an admin previews a higher automatic limit and conversation-only changes before saving", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  const settings = fake.account.admin?.settings;
  if (!settings || !fake.account.policy) throw Error("Missing policy");
  settings.assistantId = inbox2;
  settings.autoDraftFor = fake.account.policy.userId;
  const app = await renderApp("/org/" + ORG_ID + "/support?settings=1", { api });
  await showIn(app.services, "en");
  const desk = screen();
  await click(await desk.findByText("Limit changes to individual conversations"));
  await button("Access");
  const trigger = await desk.findByRole("combobox", { name: /Daily attempt limit/ });
  expect(trigger.textContent).toContain("60");
  trigger.focus();
  await act(async () => fireEvent.keyDown(trigger, { key: "Enter" }));
  await click(await desk.findByRole("option", { name: "300" }));
  await button("Preview");
  const preview = within(await desk.findByRole("dialog"));
  expect(preview.getByText("300")).toBeTruthy();
  expect(preview.getByText("Help, Unassigned")).toBeTruthy();
  expect(preview.getAllByText("Mira")).toHaveLength(2);
  expect(fake.calls.find((c) => c.connection === "preview")?.json).toMatchObject({
    settings: { writes: true, conversationActionsOnly: true, draftDailyLimit: 300 },
  });
  await button("Cancel", preview);
  expect(fake.calls.some((c) => c.connection === "apply")).toBe(false);
});

test("access lists have no unreachable options after the first hundred and search all inboxes", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  const dir = fake.account.admin?.dir;
  if (!dir) throw Error("Missing directory");
  dir.teams = Array.from({ length: 104 }, (_, i) => ({ id: String(i + 1), name: "Sample team " + (i + 1) }));
  const app = await renderApp("/org/" + ORG_ID + "/support?settings=1", { api });
  await showIn(app.services, "en");
  const desk = screen();
  await button("Access");
  const field = await desk.findByRole("searchbox", { name: "Inboxes" });
  expect(desk.queryByText("Sample team 104")).toBeNull();
  await button("Load more");
  expect(desk.getByText("Sample team 104")).toBeTruthy();
  await edit(field, "unknown team");
  expect(desk.getByText("No matching options")).toBeTruthy();
  await edit(field, "TEAM 104");
  expect(desk.getByText("Sample team 104")).toBeTruthy();
  expect(desk.queryByText("Sample team 103")).toBeNull();
  expect(fake.calls.some((c) => c.connection === "apply")).toBe(false);
});

test("a conversation-only operator can read customer tickets and discuss them without a provider composer", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  fake.account.conversationActionsOnly = true;
  const row = fake.rows[0];
  if (!row) throw Error("Missing ticket");
  row.kind = "ticket";
  row.ticket = { number: "123", category: "Customer", type: "Help", state: "Open" };
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  const desk = screen();
  expect(await desk.findByText(/Read only/)).toBeTruthy();
  expect(desk.queryByRole("combobox", { name: "Change assignee" })).toBeNull();
  expect(desk.queryByRole("combobox", { name: "Change team" })).toBeNull();
  expect(desk.queryByRole("textbox", { name: "Reply" })).toBeNull();
  expect(desk.queryByRole("button", { name: "Internal note" })).toBeNull();
  await button("Team chat");
  await edit(await desk.findByRole("textbox", { name: "Team chat" }), "Look at the receipt");
  expect(fake.calls.some((c) => c.path === "review" || c.path === "execute")).toBe(false);
});
test("revoked access drops the conversation and its customer data on refresh", async () => {
  const { fake, app } = await start(target);
  const s = screen();
  await s.findByRole("textbox", { name: "Reply" });
  fake.revoke();
  await button("Refresh", within(s.getByRole("heading", { name: "Support", level: 1 }).parentElement as HTMLElement));
  expect(await s.findByText(/Ask the workspace administrator/)).toBeTruthy();
  expect(s.queryByRole("textbox", { name: "Reply" })).toBeNull();
  expect(document.body.textContent).not.toContain("Missing course receipt");
  expect(
    app.services.queryClient
      .getQueryCache()
      .findAll({ predicate: (q) => q.queryKey[0] === "support-desk" && q.queryKey[3] === "view" }),
  ).toHaveLength(0);
});
test("team chat never posts an Intercom note or reply", async () => {
  const { fake } = await start(target);
  const s = screen();
  await button("Team chat");
  await edit(await s.findByRole("textbox", { name: "Team chat" }), "Check where the invoice went");
  await button("Post in team chat");
  expect(fake.calls.some((c) => c.path === "work" && (c.json as { kind?: string })?.kind === "chat")).toBe(true);
  expect(fake.calls.some((c) => c.path === "review" || c.path === "execute")).toBe(false);
});

test("a manual panel reads only on expansion and formats approved values with a single refresh control", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  let reads = 0;
  fake.panel(async () => ({
    entry: "receipt_summary",
    input: {},
    result: {
      content: "",
      data: {
        student: "Ari",
        verified: "2026-02-15T13:00:00+00:00",
        payment_status: ++reads === 1 ? "Processing" : "Confirmed",
      },
    },
  }));
  const panel = fake.panels[0];
  if (!panel) throw Error("Missing panel");
  panel.load = "manual";
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  const s = screen();
  const title = await s.findByRole("button", { name: "Receipts", expanded: false });
  expect(reads).toBe(0);
  await click(title);
  expect(await s.findByText("Processing")).toBeTruthy();
  expect(s.getByText("Student")).toBeTruthy();
  expect(s.getByText("Payment status")).toBeTruthy();
  expect(s.getByText("Verified").closest("div")?.textContent).toContain("2026");
  expect(s.queryByText(/T13:00:00/)).toBeNull();
  await button("Refresh · Receipts");
  expect(await s.findByText("Confirmed")).toBeTruthy();
  expect(reads).toBe(2);
  await click(title);
  expect(s.queryByText("Confirmed")).toBeNull();
  expect(fake.calls.some((v) => v.path === "panels/review")).toBe(false);
});

test("the profile only opens after refreshing an ambiguous conversation with one verified contact", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  fake.contacts.push("88");
  fake.panel(async () => ({
    entry: "receipt_summary",
    input: {},
    result: { content: "", data: { student: "Sal Lee" } },
  }));
  const entry = fake.panels[0]?.tools[0];
  if (!entry) throw Error("Missing entry");
  entry.fields = ["external"];
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "es");
  expect(await screen().findByText(/Este caso tiene varios contactos/)).toBeTruthy();
  expect(screen().getByRole("button", { name: "Actualizar conversación" })).toBeTruthy();
  expect(fake.calls.some((c) => c.path === "panels/open")).toBe(false);
  const row = fake.rows.find((v) => v.externalId === caseId);
  if (!row) throw Error("No case");
  fake.contacts.splice(1);
  row.version++;
  await button("Actualizar conversación");
  expect(await screen().findByText("Sal Lee")).toBeTruthy();
  expect(screen().queryByText(/Este caso tiene varios contactos/)).toBeNull();
  expect(fake.calls.filter((c) => c.path === "panels/open")).toHaveLength(1);
  expect(fake.calls.some((c) => c.path === "panels/review")).toBe(false);
});

test("a slow student profile leaves the editor usable, times out and discards a late response after retry", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  const first = Promise.withResolvers<void>();
  let count = 0;
  fake.panel(async () => {
    const late = ++count === 1;
    if (late) await first.promise;
    return {
      entry: "receipt_summary",
      input: {},
      result: { content: "", data: { student: late ? "Old result" : "New result" } },
    };
  });
  const callbacks = new Map<number, () => void>();
  const real = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: () => void, ms?: number, ...args: unknown[]) => {
    if (ms === 3500 || ms === 35000) callbacks.set(ms, fn);
    return real(fn, ms, ...args);
  }) as typeof setTimeout;
  try {
    const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
    await showIn(app.services, "en");
    await waitFor(() => expect(count).toBe(1));
    await act(async () => callbacks.get(3500)?.());
    expect(screen().getByText(/Still waiting for the service/)).toBeTruthy();
    await edit(screen().getByRole("textbox", { name: "Reply" }), "Please wait a moment");
    await act(async () => callbacks.get(35000)?.());
    expect(screen().getByText(/service took too long/)).toBeTruthy();
    await button("Try again");
    expect(await screen().findByText("New result")).toBeTruthy();
    await act(async () => first.resolve());
    expect(screen().queryByText("Old result")).toBeNull();
    expect(screen().getByDisplayValue("Please wait a moment")).toBeTruthy();
    expect(count).toBe(2);
  } finally {
    globalThis.setTimeout = real;
    first.resolve();
  }
});

test("approved fields filter locally and a dismissed additional read cannot replace the student profile", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  const late = Promise.withResolvers<void>();
  let reads = 0;
  fake.panel(async () => {
    if (++reads === 2) {
      await late.promise;
      return { entry: "receipt_summary", input: {}, result: { content: "Old group", data: {} } };
    }
    return {
      entry: "receipt_summary",
      input: {},
      result: {
        content: "",
        data:
          reads === 1
            ? {
                student: "Ana",
                payments: "Matrícula",
                licenses: "Pending",
                access: false,
                certificates: "None",
                progress: 0,
              }
            : { course: "Biology" },
      },
    };
  });
  fake.panels[0]?.tools.push({ name: "extra_courses", mode: "read", label: "Other courses", fields: ["contact"] });
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  const s = screen();
  const filter = await s.findByRole("searchbox", { name: "Find a field or value" });
  await edit(filter, "matricula");
  expect(s.getByText("Matrícula")).toBeTruthy();
  expect(s.queryByText("Ana")).toBeNull();
  expect(reads).toBe(1);
  await edit(filter, "");
  await button("Other courses");
  await waitFor(() => expect(reads).toBe(2));
  await button("Close details");
  await act(async () => late.resolve());
  expect(s.queryByText("Old group")).toBeNull();
  await button("Other courses");
  expect(await s.findByText("Biology")).toBeTruthy();
  expect(s.getByText("Ana")).toBeTruthy();
  expect(fake.calls.filter((c) => c.path === "execute")).toHaveLength(0);
});
test("the student profile follows the UI language and stays usable during an independent request history failure", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  fake.panelActivity.error = new ApiError(503, "temporary", "private diagnostic");
  let reads = 0;
  fake.panel(async () => {
    if (++reads === 1) throw new ApiError(400, "invalid_request", "private diagnostic", { issue: "panelNoEmail" });
    return { entry: "receipt_summary", input: {}, result: { content: "", data: { student: "Lee" } } };
  });
  const panel = fake.panels[0];
  if (!panel) throw Error();
  panel.name = "Ficha del estudiante";
  panel.tools.push({ name: "resend", label: "Solicitar reenvío de certificado", mode: "review", fields: [] });
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  const s = screen();
  const issue = await s.findByText(/The contact has no email address/);
  expect(s.getByText("Student profile")).toBeTruthy();
  expect(s.getByText("Could not load pending requests.")).toBeTruthy();
  expect(s.queryByText(/private diagnostic/)).toBeNull();
  const section = issue.closest("section");
  if (!section) throw Error();
  await button("Try again", within(section));
  expect(await s.findByText("Lee")).toBeTruthy();
  expect(s.getByRole("button", { name: "Request certificate resend" })).toBeTruthy();
  await showIn(app.services, "es");
  expect(await s.findByText("Ficha del estudiante")).toBeTruthy();
  expect(reads).toBe(2);
  expect(fake.calls.some((v) => v.path === "panels/review")).toBe(false);
});

test("a failed automatic read can retry without opening a review or resending case data on each keystroke", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  let reads = 0;
  fake.panel(async () => {
    if (++reads === 1) throw Error("Service unavailable");
    return { entry: "receipt_summary", input: {}, result: { content: "", data: { receipt: "Recovered receipt" } } };
  });
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  const s = screen();
  expect(await s.findByText("Could not load this panel")).toBeTruthy();
  await button("Try again");
  expect(await s.findByText("Recovered receipt")).toBeTruthy();
  await edit(s.getByRole("textbox", { name: "Reply" }), "Unsaved message");
  expect(reads).toBe(2);
  expect(fake.calls.some((v) => v.path === "panels/review")).toBe(false);
});

test("desktop uses approved data and drops late responses from another account even with the same case id", async () => {
  const win = window as { __agentesDesktop?: unknown };
  win.__agentesDesktop = { platform: "linux" };
  try {
    const api = createFakeApi();
    const fake = sampleSupport(api);
    const first = Promise.withResolvers<void>();
    let original = false;
    fake.panel(async (connection, id) => {
      if (connection === inboxId) {
        original = true;
        await first.promise;
      }
      return {
        html: "<button>Embedded</button>",
        entry: "receipt_summary",
        input: { external_id: "sample-42" },
        result: { content: "", data: { receipt: (connection === inboxId ? "School-" : "Music-") + id } },
      };
    });
    const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
    const desk = screen();
    await desk.findByText("Receipts");
    await waitFor(() => expect(original).toBe(true));
    await act(async () => {
      await app.router.navigate({
        to: "/org/$orgId/support",
        params: { orgId: ORG_ID },
        search: { account: inbox2, case: caseId },
      });
    });
    await desk.findByText("Music-" + caseId);
    await act(async () => {
      first.resolve();
    });
    await settle(5);
    expect(desk.queryByText("School-" + caseId)).toBeNull();
    expect(document.querySelector('iframe[title="Receipts"]')).toBeNull();
    expect(desk.getByText("Music-" + caseId)).toBeTruthy();
  } finally {
    delete win.__agentesDesktop;
  }
});

test("note formatting previews the selected words, stays internal and survives a cancelled review", async () => {
  const { fake } = await start(target);
  const d = screen();
  await d.findByRole("textbox", { name: "Reply" });
  await button("Internal note");
  const input = (await d.findByRole("textbox", { name: "Internal note" })) as HTMLTextAreaElement;
  await edit(input, "Just for our team");
  await button("Formatting");
  await act(async () => {
    input.focus();
    input.setSelectionRange(5, 8);
    fireEvent.select(input);
  });
  await button("Bold");
  expect(document.querySelector(".sd-format-preview [data-emphasis='bold']")?.textContent).toBe("for");
  await button("Review · Internal note");
  const dialog = await d.findByRole("dialog");
  expect(dialog.querySelector("[data-emphasis='bold']")?.textContent).toBe("for");
  expect(fake.calls.find((v) => v.path === "review")?.json).toMatchObject({
    action: { kind: "note", body: "Just for our team", marks: [{ start: 5, end: 8, style: "bold" }] },
  });
  expect(dialog.textContent).not.toContain("draftRevision");
  await button("Cancel", within(dialog));
  await button("Reply");
  expect(d.getByRole("textbox", { name: "Reply" }).textContent).toBe("");
  expect(d.queryByRole("button", { name: "Bold" })).toBeNull();
});
test("note audience follows the case through refresh and keyboard navigation, with a separate review", async () => {
  const { app, fake } = await start(target);
  const desk = screen();
  await desk.findByRole("textbox", { name: "Reply" });
  await button("Internal note");
  const note = await desk.findByRole("textbox", { name: "Internal note" });
  await edit(note, "Private follow-up");
  await button("Review · Internal note");
  expect((await desk.findByRole("dialog")).textContent).toContain("Private follow-up");
  const source = fake.rows.find((r) => r.externalId === caseId);
  if (!source) throw Error("Missing source");
  source.version++;
  await act(async () => {
    await app.services.queryClient.invalidateQueries({ queryKey: ["support-desk"] });
  });
  await settle(6);
  expect(desk.queryByRole("dialog")).toBeNull();
  expect(desk.getByRole("button", { name: "Review · Internal note" }).hasAttribute("disabled")).toBe(true);
  expect(fake.calls.some((c) => c.path === "execute")).toBe(false);
  await button("Refresh conversation");
  const restored = (await desk.findByRole("textbox", { name: "Internal note" })) as HTMLTextAreaElement;
  expect(restored.value).toBe("Private follow-up");
  const key = async (element: Element, k: string, ctrlKey = false) => {
    await act(async () => fireEvent.keyDown(element, { key: k, ctrlKey }));
    await settle(6);
  };
  await key(restored, "j");
  expect(desk.getByRole("textbox", { name: "Internal note" })).toBe(restored);
  await key(document.body, "j");
  expect(((await desk.findByRole("textbox", { name: "Reply" })) as HTMLTextAreaElement).value).toBe("");
  await key(document.body, "k");
  const back = (await desk.findByRole("textbox", { name: "Internal note" })) as HTMLTextAreaElement;
  expect(back.value).toBe("Private follow-up");
  await key(back, "Enter", true);
  const review = within(await desk.findByRole("dialog"));
  expect(review.getByText("Private follow-up")).toBeTruthy();
  expect(review.getByText("Internal to Intercom teammates")).toBeTruthy();
  expect(review.queryByText(/Recipients|Jas/)).toBeNull();
  expect(fake.calls.some((c) => c.path === "execute")).toBe(false);
});
test("without a reply grant, returning from team chat shows the conversation without a customer input", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  if (!fake.account.policy) throw Error("Missing policy");
  fake.account.policy.grants = ["read", "chat"];
  fake.account.canWrite = false;
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  const desk = screen();
  await button("Team chat");
  await edit(await desk.findByRole("textbox", { name: "Team chat" }), "Question for team");
  await button("Conversation");
  expect(desk.queryByRole("textbox", { name: "Reply" })).toBeNull();
  expect(desk.queryByText("Question for team")).toBeNull();
  expect(fake.calls.some((c) => c.path === "review" || c.path === "execute")).toBe(false);
});

test("a suggested answer stays separate until the operator explicitly uses it, then still requires review", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  fake.work.suggestion = {
    name: "Support assistant",
    at: new Date().toISOString(),
    text: "Your receipt is in your account.",
  };
  const app = await renderApp("/org/" + ORG_ID + "/support?account=" + inboxId + "&case=" + caseId, { api });
  await showIn(app.services, "en");
  const desk = screen();
  const draft = (await desk.findByRole("textbox", { name: "Reply" })) as HTMLTextAreaElement;
  await edit(draft, "Existing operator draft");
  await button("Review AI draft");
  const preview = within(await desk.findByRole("region", { name: "AI help" }));
  expect(preview.getByText("Your receipt is in your account.")).toBeTruthy();
  expect(draft.value).toBe("Existing operator draft");
  await button("Replace the reply draft", preview);
  expect(draft.value).toBe("Your receipt is in your account.");
  await button("Undo");
  expect(draft.value).toBe("Existing operator draft");
  expect(fake.calls.some((c) => ["assistant", "review", "execute"].includes(c.path))).toBe(false);
});

test("the name of a service policy is separate from its status and a missing local deadline", async () => {
  await start(target, "es");
  const view = screen();
  const policy = await view.findByText("Política de SLA");
  expect(policy.nextElementSibling?.textContent).toBe("Classroom");
  expect(view.getByText("Estado del SLA").nextElementSibling?.textContent).toBe("Activo");
  expect(view.queryByText("Plazo de respuesta")).toBeNull();
});

test("load more works during a background refresh and ignores a double click", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  fake.paging.size = 1;
  const ready = Promise.withResolvers<void>();
  const request = api.supportDesk;
  let queues = 0;
  api.supportDesk = async (...args) => {
    if (args[1][1] === "queue" && ++queues === 2) await ready.promise;
    return request(...args);
  };
  const app = await renderApp("/org/" + ORG_ID + "/support?account=" + inboxId, { api });
  await showIn(app.services, "en");
  const more = await screen().findByRole("button", { name: "Load more" });
  try {
    void app.services.queryClient.invalidateQueries({ predicate: (q) => q.queryKey[5] === "queue" });
    await waitFor(() => expect(queues).toBe(2));
    await act(async () => {
      fireEvent.click(more);
      fireEvent.click(more);
    });
    expect(await screen().findByRole("button", { name: /Reset my progress/ })).toBeTruthy();
    expect(queues).toBe(3);
    expect(screen().queryByRole("button", { name: "Load more" })).toBeNull();
    expect(fake.calls.some((c) => c.path === "detail")).toBe(false);
  } finally {
    await act(async () => ready.resolve());
  }
  expect(screen().getByRole("button", { name: /Reset my progress/ })).toBeTruthy();
});

test("a slow queue and timeline have separate loading states and recent cases reuse the exact version", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  const first = fake.rows[0];
  const second = fake.rows[1];
  if (!first || !second) throw Error("Missing support cases");
  first.unread = true;
  first.preview = "Receipt question for the first case";
  second.preview = "Progress question for the second case";
  const queue = Promise.withResolvers<void>();
  const history = Promise.withResolvers<void>();
  const request = api.supportDesk;
  api.supportDesk = async (...args) => {
    const path = args[1][1];
    if (path === "queue") await queue.promise;
    if (path === "detail" && args[2]?.query?.externalId === caseId) await history.promise;
    return request(...args);
  };
  const app = await renderApp("/org/" + ORG_ID + "/support?account=" + inboxId, { api });
  await showIn(app.services, "en");
  const s = screen();
  expect(await s.findByRole("status", { name: "Loading the list" })).toBeTruthy();
  const count = (path: string) => fake.calls.filter((c) => c.path === path).length;
  await act(async () => queue.resolve());
  await button(/Missing course receipt/);
  expect(await s.findByRole("status", { name: "Loading messages" })).toBeTruthy();
  const opening = within(s.getByRole("region", { name: "Conversation" }));
  expect(opening.getByRole("button", { name: "Back" })).toBeTruthy();
  expect(opening.getByText(/Missing course receipt/)).toBeTruthy();
  expect(opening.queryByText("Receipt question for the first case")).toBeNull();
  expect(s.queryByRole("textbox", { name: "Reply" })).toBeNull();
  expect(fake.calls.some((c) => c.path === "work" && !c.json)).toBe(true);
  await act(async () => history.resolve());
  const reply = await s.findByRole("textbox", { name: "Reply" });
  // Both panes mounted after a loading state. Their offscreen rows must also
  // finish drawing so a screen reader can reach them without scrolling.
  await waitFor(() => {
    expect(document.querySelectorAll(".sd-case[data-drawn]")).toHaveLength(fake.rows.length);
    expect(document.querySelectorAll(".sd-stream[data-drawn] .sd-message-row")).toHaveLength(1);
  });
  await edit(reply, "Draft stays here");
  await button(/Reset my progress/);
  await s.findByRole("textbox", { name: "Reply" });
  expect(s.queryByDisplayValue("Draft stays here")).toBeNull();
  await button(/Missing course receipt/);
  expect(await s.findByDisplayValue("Draft stays here")).toBeTruthy();
  expect(count("detail")).toBe(2);
  expect(count("queue")).toBe(1);
  expect(count("current")).toBe(0);
  expect(count("read")).toBe(1);
  expect(first.unread).toBe(false);
  expect(fake.calls.filter((c) => c.path === "work" && !c.json)).toHaveLength(3);
  await button(/Reset my progress/);
  first.version++;
  first.preview = "Updated receipt question";
  await act(async () => {
    await app.services.queryClient.invalidateQueries({ predicate: (q) => q.queryKey[5] === "queue" });
  });
  await settle(4);
  await button(/Missing course receipt/);
  await s.findByRole("textbox", { name: "Reply" });
  expect(count("detail")).toBe(3);
  expect(count("read")).toBe(1);
  expect(count("execute")).toBe(0);
});

test("a transient refresh keeps the desk and unsent text, but a denied case cannot reuse its history", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  const request = api.supportDesk;
  let offline = false;
  let blocked = false;
  api.supportDesk = async (...args) => {
    const path = args[1][1];
    if (offline && (!path || path === "queue" || path === "detail")) throw new TypeError("offline");
    if (blocked && path === "work" && !args[2]?.json && args[2]?.query?.externalId === caseId)
      throw new ApiError(403, "forbidden", "Refused");
    return request(...args);
  };
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  const s = screen();
  await edit(await s.findByRole("textbox", { name: "Reply" }), "Pending answer");
  const refresh = async () => {
    await act(async () => {
      await app.services.queryClient.invalidateQueries({ queryKey: ["support-desk"] });
    });
    await settle(5);
  };
  offline = true;
  await refresh();
  expect(s.getByDisplayValue("Pending answer")).toBeTruthy();
  expect(s.getAllByText(/Data may be out of date/).length).toBeGreaterThan(0);
  expect(s.getByRole("button", { name: "Review · Reply" }).hasAttribute("disabled")).toBe(true);
  offline = false;
  await refresh();
  expect(s.getByRole("button", { name: "Review · Reply" }).hasAttribute("disabled")).toBe(false);
  expect(s.getByDisplayValue("Pending answer")).toBeTruthy();
  blocked = true;
  await refresh();
  expect(s.queryByRole("textbox", { name: "Reply" })).toBeNull();
  await button(/Reset my progress/);
  await s.findByRole("textbox", { name: "Reply" });
  const cached = app.services.queryClient.getQueryCache().findAll({ queryKey: ["support-desk"] });
  expect(
    cached.some(
      (q) => q.queryKey[6] === "timeline" && (q.queryKey[5] as { externalId?: string })?.externalId === caseId,
    ),
  ).toBe(false);
  await button(/Missing course receipt/);
  expect(await s.findByRole("button", { name: "Refresh conversation" })).toBeTruthy();
  expect(s.queryByDisplayValue("Pending answer")).toBeNull();
  expect(fake.calls.some((c) => c.path === "review" || c.path === "execute")).toBe(false);
});

test("a hidden inspector does not request contact data until it can be shown", async () => {
  const style = document.createElement("style");
  style.textContent = ".sd-side {display: none}";
  document.head.append(style);
  try {
    const { fake } = await start(target);
    await screen().findByRole("textbox", { name: "Reply" });
    await settle(4);
    expect(fake.calls.some((c) => c.path === "contact")).toBe(false);
    style.remove();
    await button(/Reset my progress/);
    await screen().findByRole("textbox", { name: "Reply" });
    await settle(4);
    expect(fake.calls.filter((c) => c.path === "contact")).toHaveLength(1);
  } finally {
    style.remove();
  }
});

test("an internal thread stays linked while editing and a slow draft lookup never enables an early send", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  const when = { at: new Date().toISOString(), actor: "operator" };
  fake.work.chat.push(
    { ...when, id: "one", text: { text: "First internal message", mentions: [] } },
    { ...when, id: "two", text: { text: "Reply in that thread", parent: "one", mentions: [] } },
  );
  fake.work.own.push({ ...when, kind: "pin", key: "two", data: {} });
  const ready = Promise.withResolvers<void>();
  const request = api.supportDesk;
  api.supportDesk = async (...args) => {
    if (args[1][1] === "work" && !args[2]?.json) await ready.promise;
    return request(...args);
  };
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  const s = screen();
  const room = within(await s.findByRole("region", { name: "Conversation" }));
  const reply = await room.findByRole("textbox", { name: "Reply" });
  expect(reply.hasAttribute("disabled")).toBe(true);
  expect(await room.findByText("Loading")).toBeTruthy();
  await act(async () => ready.resolve());
  await button("Team chat");
  const article = (await s.findByText("Reply in that thread")).closest("article");
  if (!article) throw Error("Missing thread");
  const thread = within(article);
  expect(thread.getByText("First internal message")).toBeTruthy();
  expect(thread.getByRole("button", { name: "Favorite" }).getAttribute("aria-pressed")).toBe("true");
  await button("Reply", thread);
  await edit(s.getByRole("textbox", { name: "Team chat" }), "Reply for teammates");
  expect(s.getByText("Reply in that thread").closest("article")).toBe(article);
  await button("Post in team chat");
  expect(fake.calls.find((call) => (call.json as { kind?: string })?.kind === "chat")?.json).toMatchObject({
    text: "Reply for teammates",
    parent: "two",
  });
  expect(fake.calls.some((call) => call.path === "review" || call.path === "execute")).toBe(false);
});

test("drag uses the visible split and keeps a second resize while the first save is in flight", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  const gate = Promise.withResolvers<void>();
  const sent: number[][] = [];
  const request = api.supportDesk;
  api.supportDesk = async (...args) => {
    if (args[1][1] === "preferences" && args[2]?.json) {
      sent.push((args[2].json as { data: { columns: number[] } }).data.columns);
      await gate.promise;
    }
    return request(...args);
  };
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  const s = screen();
  const getGrip = (pane: string) => s.findByRole("separator", { name: "Resize panel · " + pane });
  const nav = await getGrip("Inboxes");
  const list = await getGrip("Conversations");
  const side = await getGrip("Details");
  const mouse = { pointerType: "mouse", pointerId: 9, button: 0 };
  // A narrow window can make the visible width different from the stored one.
  Object.defineProperty(nav.parentElement, "offsetWidth", { configurable: true, value: 230 });
  const drag = async (el: HTMLElement, dx: number, cancel = false) => {
    await act(async () => {
      fireEvent.pointerDown(el, { ...mouse, clientX: 300 });
      fireEvent.pointerMove(el, { ...mouse, clientX: 300 + dx });
      await new Promise(requestAnimationFrame);
    });
    const value = Number(el.getAttribute("aria-valuenow"));
    await act(async () =>
      (cancel ? fireEvent.pointerCancel : fireEvent.pointerUp)(el, { ...mouse, clientX: 300 + dx }),
    );
    return value;
  };
  expect(await drag(nav, -21, true)).toBe(209);
  expect(sent).toHaveLength(0);
  expect(await drag(nav, -18)).toBe(212);
  Object.defineProperty(nav.parentElement, "offsetWidth", { configurable: true, value: 0 });
  expect(sent[0]?.[0]).toBe(212);
  const listSize = Number(list.getAttribute("aria-valuenow"));
  const sideSize = Number(side.getAttribute("aria-valuenow"));
  expect(await drag(list, 25)).toBe(listSize + 25);
  expect(await drag(side, 22)).toBe(sideSize - 22);
  expect(sent).toHaveLength(1);
  await act(async () => gate.resolve());
  await settle(3);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual([212, listSize + 25, sideSize - 22]);
  expect(fake.calls.filter((call) => call.path === "preferences" && !call.json)).toHaveLength(1);
  expect(fake.calls.filter((call) => call.path === "detail")).toHaveLength(1);
});

test("Spanish filters describe which options are included before a choice is made", async () => {
  await start("", "es");
  await button("Filtros");
  const dialog = within(await screen().findByRole("dialog", { name: "Filtros" }));
  for (const [name, expected] of [
    ["Bandejas de equipo", "Todas"],
    ["Compañeros", "Todos"],
    ["Canal", "Todos los canales"],
    ["Buscar en", "Todo"],
    ["Estado del SLA", "Todos los estados"],
    ["Filtrar por atributo", "Sin filtro"],
  ] as const)
    expect(dialog.getByRole("combobox", { name }).textContent).toContain(expected);
});

test("filters apply several attributes together and stop an inverted local date range", async () => {
  const { fake } = await start();
  const requests = () => fake.calls.filter((call) => call.path === "queue");
  const s = screen();
  await s.findByRole("button", { name: /Missing course receipt/ });
  const initial = requests().length;
  await button("Filters");
  const dialog = within(await s.findByRole("dialog", { name: "Filters" }));
  await edit(dialog.getByLabelText("From"), "2026-12-10");
  await edit(dialog.getByLabelText("Until"), "2026-12-09");
  expect((dialog.getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(true);
  await edit(dialog.getByLabelText("Until"), "2026-12-11");
  const setField = async (name: string, value: string) => {
    await click(dialog.getByRole("combobox", { name: "Filter by attribute" }));
    await click(await s.findByRole("option", { name }));
    await edit(dialog.getByLabelText("Exact value"), value);
  };
  await setField("Subject", "Receipt");
  await button("Add another attribute", dialog);
  await setField("Language", "es");
  expect(requests()).toHaveLength(initial);
  await button("Apply", dialog);
  expect(requests()).toHaveLength(initial + 1);
  expect(requests().at(-1)?.json).toMatchObject({
    conditions: [{ field: "Subject", equals: "Receipt" }],
    field: "Language",
    equals: "es",
    after: new Date("2026-12-10T00:00:00").toISOString(),
    before: new Date("2026-12-11T23:59:59.999").toISOString(),
  });
});
test("paging in the queue preserves the previous results, stops at the last page and never fetches a case", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  fake.paging.size = 1;
  const app = await renderApp("/org/" + ORG_ID + "/support?account=" + inboxId, { api });
  await showIn(app.services, "en");
  const list = screen();
  const more = await list.findByRole("button", { name: "Load more" });
  expect(list.queryByRole("button", { name: /Reset my progress/ })).toBeNull();
  await click(more);
  expect(await list.findByRole("button", { name: /Reset my progress/ })).toBeTruthy();
  expect(list.getByRole("button", { name: /Missing course receipt/ })).toBeTruthy();
  expect(list.queryByRole("button", { name: "Load more" })).toBeNull();
  expect(fake.calls.filter((c) => c.path === "queue")).toHaveLength(2);
  expect(fake.calls.some((c) => c.path === "detail")).toBe(false);
});

test("search and the table use the same queue and returning from a row restores the table", async () => {
  const { fake } = await start();
  const s = screen();
  await s.findByRole("button", { name: /Missing course receipt/ });
  const fetched = () => fake.calls.filter((item) => item.path === "queue").length;
  const requests = fetched();
  await click(s.getByRole("button", { name: "Search conversations and contacts", expanded: false }));
  const input = await s.findByRole("searchbox");
  expect(document.activeElement).toBe(input);
  await edit(input, "unfinished");
  await act(async () => fireEvent.keyDown(input, { key: "Escape" }));
  expect(s.queryByRole("searchbox")).toBeNull();
  await click(s.getByRole("radio", { name: "Table view" }));
  const table = within(await s.findByRole("table", { name: "Conversations" }));
  expect(table.getByRole("columnheader", { name: "Assignee" })).toBeTruthy();
  expect(table.getAllByRole("row")).toHaveLength(fake.rows.length + 1);
  await click(table.getByRole("button", { name: /Missing course receipt/ }));
  const conversation = within(await s.findByRole("region", { name: "Conversation" }));
  await conversation.findByRole("textbox", { name: "Reply" });
  await button("Back", conversation);
  expect(await s.findByRole("table", { name: "Conversations" })).toBeTruthy();
  expect(fetched()).toBe(requests);
  await click(s.getByRole("radio", { name: "List view" }));
  expect(s.queryByRole("table", { name: "Conversations" })).toBeNull();
});

test("searching the archive keeps filters local until submit and a new search clears old criteria", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  if (!fake.account.policy) throw Error();
  fake.account.policy.deskRole = "operator";
  fake.account.policy.rights = ["olderHistory"];
  fake.account.historyDays = 90;
  fake.account.dataFields = ["email"];
  fake.account.includeTickets = true;
  const app = await renderApp("/org/" + ORG_ID + "/support?account=" + inboxId, { api });
  await showIn(app.services, "en");
  const s = screen();
  await button("Search conversations and contacts");
  await button(/Search older history/);
  const d = within(await s.findByRole("dialog", { name: "Search older history" }));
  const calls = () => fake.calls.filter((c) => c.path === "archive");
  await button("Filters", d);
  const dates = () => d.getByRole("combobox", { name: "Last update" });
  await click(dates());
  await click(await s.findByRole("option", { name: "Last calendar year" }));
  expect(dates().textContent).toContain("Last calendar year");
  expect((d.getByLabelText("From") as HTMLInputElement).value).toMatch(/^\d{4}-01-01$/);
  expect((d.getByLabelText("Until") as HTMLInputElement).value).toMatch(/^\d{4}-12-31$/);
  await click(dates());
  await click(await s.findByRole("option", { name: "All dates" }));
  expect((d.getByLabelText("From") as HTMLInputElement).value).toBe("");
  expect((d.getByLabelText("Until") as HTMLInputElement).value).toBe("");
  await edit(d.getByLabelText("Exact email of the original sender"), "user@example.org");
  expect(calls()).toHaveLength(0);
  await button("Search Intercom", d);
  expect(calls()).toHaveLength(1);
  expect(calls()[0]?.json).toMatchObject({ kind: "conversation", email: "user@example.org", term: "" });
  expect(await d.findByText(/No cases match/)).toBeTruthy();
  await button(/Filters/, d);
  await button("Clear filters", d);
  expect(d.getByRole("button", { name: "Search Intercom" }).hasAttribute("disabled")).toBe(true);
  await edit(d.getByRole("searchbox"), "ten words are way too many to look for here");
  expect(d.getByText(/Enter up to 8/)).toBeTruthy();
  expect(calls()).toHaveLength(1);
});
test("linked notes load on request, page independently and review deletion without affecting the reply", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  if (!fake.account.policy) throw Error();
  fake.account.policy.deskRole = "supervisor";
  fake.account.policy.rights = ["deleteProfileNotes"];
  fake.account.includeContacts = true;
  fake.account.dataFields = ["notes"];
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  const s = screen();
  const notes = await s.findByText("Contact notes");
  expect(fake.calls.some((v) => v.path === "profile-activity")).toBe(false);
  await click(notes);
  expect(await s.findByText("Call in the afternoon")).toBeTruthy();
  await button("Show older entries");
  expect(await s.findByText("Earlier note")).toBeTruthy();
  expect(s.getByText("Call in the afternoon")).toBeTruthy();
  await click(s.getByRole("button", { name: /Review deletion.*Kai/ }));
  const d = within(await s.findByRole("dialog"));
  expect(d.getByText(/permanently removes the note/)).toBeTruthy();
  expect(d.getByRole("button", { name: "Delete profile note" }).hasAttribute("disabled")).toBe(true);
  await click(d.getByRole("button", { name: "Cancel" }));
  expect(fake.calls.some((v) => v.path === "execute")).toBe(false);
  await click(s.getByRole("button", { name: /Review deletion.*Kai/ }));
  const again = within(await s.findByRole("dialog"));
  await click(again.getByRole("checkbox"));
  await click(again.getByRole("button", { name: "Delete profile note" }));
  await waitFor(() => expect(fake.calls.filter((v) => v.path === "execute")).toHaveLength(1));
  await waitFor(() => expect(s.getByText("No notes on this profile yet.")).toBeTruthy());
  expect(s.queryByText("Call in the afternoon")).toBeNull();
});
test("permanent deletion is isolated from profile edits, requires the exact ID and remains reviewable", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  if (!fake.account.policy) throw Error();
  fake.account.policy.deskRole = "supervisor";
  fake.account.policy.rights = ["deleteContacts"];
  fake.account.includeContacts = true;
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  const s = screen();
  const room = within(await s.findByRole("region", { name: "Conversation" }));
  await act(async () => fireEvent.keyDown(await room.findByRole("button", { name: "Actions" }), { key: "ArrowDown" }));
  await click(await s.findByRole("menuitem", { name: "Actions" }));
  await button("Supervisor tools");
  expect(s.queryByText("Block contact")).toBeNull();
  expect(s.queryByText("Request company deletion")).toBeNull();
  await button("Delete contact");
  const d = within(await s.findByRole("dialog"));
  const match = d.getByLabelText("Type the displayed ID to confirm");
  await edit(match, "999");
  expect(d.getByRole("button", { name: "Review" }).hasAttribute("disabled")).toBe(true);
  await edit(match, "99");
  expect(d.getByRole("button", { name: "Review" }).hasAttribute("disabled")).toBe(false);
  await button("Review", d);
  const r = within(await s.findByRole("dialog"));
  expect(r.getByRole("button", { name: "Delete contact" }).hasAttribute("disabled")).toBe(true);
  await button("Cancel", r);
  expect(fake.calls.some((v) => v.path === "execute")).toBe(false);
});
test("supervision actions require the specific grant and explicit acknowledgement, cancellation never executes", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  if (!fake.account.policy) throw Error("Missing policy");
  fake.account.policy.deskRole = "supervisor";
  fake.account.policy.rights = ["blockContacts"];
  fake.account.includeContacts = true;
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  const s = screen();
  const room = within(await s.findByRole("region", { name: "Conversation" }));
  await act(async () => fireEvent.keyDown(await room.findByRole("button", { name: "Actions" }), { key: "ArrowDown" }));
  await click(await s.findByRole("menuitem", { name: "Actions" }));
  await button("Supervisor tools");
  expect(s.queryByText("Merge contacts")).toBeNull();
  expect(s.queryByText("Remove message content")).toBeNull();
  await button("Block contact");
  await button("Review");
  const d = within(await s.findByRole("dialog"));
  expect(d.getByText("Jas Student · 99")).toBeTruthy();
  const submit = d.getByRole("button", { name: "Block contact" });
  expect(submit.hasAttribute("disabled")).toBe(true);
  await click(d.getByText(/checked the affected records/));
  expect(submit.hasAttribute("disabled")).toBe(false);
  expect(fake.calls.find((c) => c.path === "review")?.json).toMatchObject({
    externalId: caseId,
    action: { kind: "contactBlock", contact: "99" },
  });
  await button("Cancel", d);
  expect(fake.calls.some((c) => c.path === "execute")).toBe(false);
});

test("the details assignee picker only prepares a review and cancel keeps the original assignee", async () => {
  const { fake } = await start(target);
  const s = screen();
  const picker = await s.findByRole("combobox", { name: "Change assignee" });
  expect(picker.textContent).toContain("Mira");
  await act(async () => fireEvent.keyDown(picker, { key: "ArrowDown" }));
  await click(await s.findByRole("option", { name: "Unassigned" }));
  const dialog = within(await s.findByRole("dialog"));
  expect(fake.calls.find((c) => c.path === "review")?.json).toMatchObject({
    externalId: caseId,
    action: { kind: "assign", type: "admin", id: "0" },
  });
  await button("Cancel", dialog);
  expect(s.getByRole("combobox", { name: "Change assignee" }).textContent).toContain("Mira");
  expect(fake.calls.some((c) => c.path === "execute")).toBe(false);
});

test("keyboard resizes preserve the list width in table mode, roll back failed saves and recover on reset", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  const request = api.supportDesk;
  let fail = false;
  api.supportDesk = async (...args) => {
    if (args[1][1] === "preferences" && args[2]?.json && fail)
      throw new ApiError(503, "unavailable", "Preferences unavailable");
    return request(...args);
  };
  const app = await renderApp("/org/" + ORG_ID + "/support", { api });
  await showIn(app.services, "en");
  const s = screen();
  const grip = await s.findByRole("separator", { name: "Resize panel · Inboxes" });
  const value = () => Number(grip.getAttribute("aria-valuenow"));
  const initial = value();
  await click(s.getByRole("radio", { name: "Table view" }));
  const table = await s.findByRole("table", { name: "Conversations" });
  const queue = table.closest(".sd-inbox");
  if (!queue) throw Error("Missing queue");
  Object.defineProperty(queue, "offsetWidth", { configurable: true, value: 1040 });
  await act(async () => fireEvent.keyDown(grip, { key: "ArrowRight" }));
  await settle(4);
  const moved = value();
  expect(moved).toBeGreaterThan(initial);
  expect(fake.calls.filter((c) => c.path === "preferences" && c.json).at(-1)?.json).toMatchObject({
    data: { columns: [moved, 308, 292], table: true },
  });
  fail = true;
  await act(async () => fireEvent.keyDown(grip, { key: "ArrowRight" }));
  await settle(4);
  expect(value()).toBe(moved);
  fail = false;
  await act(async () => fireEvent.doubleClick(grip));
  await settle(4);
  expect(value()).toBe(initial);
  expect(fake.calls.filter((c) => c.path === "preferences" && c.json)).toHaveLength(3);
});

test("a team change from the details panel uses the active case and still needs human review", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  fake.account.teams = [...fake.account.teams, { id: "13", name: "School" }];
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  const s = screen();
  const picker = await s.findByRole("combobox", { name: "Change team" });
  expect(picker.textContent).toContain("Help");
  await act(async () => fireEvent.keyDown(picker, { key: "ArrowDown" }));
  await click(await s.findByRole("option", { name: "School" }));
  const dialog = within(await s.findByRole("dialog"));
  expect(fake.calls.find((c) => c.path === "review")?.json).toMatchObject({
    externalId: caseId,
    action: { kind: "assign", type: "team", id: "13" },
  });
  await button("Cancel", dialog);
  expect(s.getByRole("combobox", { name: "Change team" }).textContent).toContain("Help");
  expect(fake.calls.some((c) => c.path === "execute")).toBe(false);
});

test("shared support uses the sender's exact id, differentiates teammates and shows the provider's main order", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  if (!fake.account.policy) throw Error("Missing policy");
  fake.account.policy.providerAdminId = null;
  fake.account.shared = true;
  fake.account.sharedAdminId = "6";
  fake.account.admins = [
    { id: "4", name: "Mira" },
    { id: "6", name: "Mira" },
  ];
  const app = await renderApp("/org/" + ORG_ID + "/support", { api });
  await showIn(app.services, "en");
  const s = screen();
  const nav = within(await s.findByRole("navigation", { name: "Inboxes" }));
  await nav.findByRole("button", { name: /Shared inbox.*2/ });
  expect(nav.queryByRole("button", { name: /Your inbox/ })).toBeNull();
  expect(nav.getByRole("button", { name: /Mentions.*0/ })).toBeTruthy();
  expect(nav.getByRole("button", { name: /Created by you.*0/ })).toBeTruthy();
  expect(
    nav
      .getAllByRole("button")
      .slice(0, 7)
      .map((item) => item.textContent?.trim().replace(/\d+$/, "").trim()),
  ).toEqual(["Search", "Shared inbox", "Mentions", "Created by you", "All", "Unassigned", "Dashboard"]);
  await button(/Shared inbox/, nav);
  expect(fake.calls.filter((c) => c.path === "queue").at(-1)?.json).toMatchObject({ admin: "6", view: "all" });
  expect(nav.getByRole("button", { name: /Shared inbox/ }).getAttribute("aria-pressed")).toBe("true");
  expect(s.getByRole("button", { name: /^State ·/ }).textContent).toContain("2 Open");
  await button(/All/, nav);
  expect(nav.getByRole("button", { name: /All/ }).getAttribute("aria-pressed")).toBe("true");
  expect(fake.calls.some((c) => c.path === "review" || c.path === "execute")).toBe(false);
});

test("the sidebar editor reorders and hides entries, groups a saved view and keeps it selected without sharing the folder", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  fake.preferences.push({
    kind: "view",
    owner: "teammate",
    key: "shared-view",
    shared: true,
    data: {
      name: "Payment questions",
      favorite: true,
      filters: { view: "all", state: "open", ascending: false, sort: "start", channel: "email" },
    },
  });
  const app = await renderApp("/org/" + ORG_ID + "/support", { api });
  await showIn(app.services, "en");
  const s = screen();
  const nav = within(await s.findByRole("navigation", { name: "Inboxes" }));
  await nav.findByRole("button", { name: "Payment questions" });
  await act(async () => fireEvent.keyDown(nav.getByRole("button", { name: "Manage" }), { key: "ArrowDown" }));
  await click(await s.findByRole("menuitem", { name: "Edit sidebar" }));
  const dialog = within(await s.findByRole("dialog"));
  await button("Move up · Mentions", dialog);
  await click(dialog.getByRole("checkbox", { name: "Created by you" }));
  await edit(dialog.getByRole("textbox", { name: "Folder name" }), "Billing");
  await button("Create custom folder", dialog);
  await click(dialog.getByRole("checkbox", { name: "Payment questions" }));
  await button("Save", dialog);
  expect(nav.queryByRole("button", { name: /^Created by you/ })).toBeNull();
  expect(nav.getAllByRole("button")[1]?.textContent).toContain("Mentions");
  expect(await nav.findByText("Billing")).toBeTruthy();
  const pref = fake.preferences.find((v) => v.kind === "preferences");
  expect(pref).toMatchObject({
    shared: false,
    data: { sidebar: { hidden: ["created"], folders: [{ name: "Billing", views: ["teammate:shared-view"] }] } },
  });
  expect(nav.queryByRole("button", { name: "Edit · Payment questions" })).toBeNull();
  await button("Payment questions", nav);
  expect(nav.getByRole("button", { name: "Payment questions" }).getAttribute("aria-pressed")).toBe("true");
  expect(nav.getByRole("button", { name: /All/ }).getAttribute("aria-pressed")).toBe("false");
  expect(fake.calls.filter((c) => c.path === "queue").at(-1)?.json).toMatchObject({ sort: "start", channel: "email" });
  await button(/Unassigned/, nav);
  expect(fake.calls.filter((c) => c.path === "queue").at(-1)?.json).not.toHaveProperty("channel");
});

const incoming = {
  role: "user",
  type: "comment",
  at: 1710286200,
  changed: null,
  redacted: false,
  authorId: "99",
  author: "Visitor",
  ai: false,
  attachments: [],
  translations: {},
};

test("activity shows the field and tag delta, fetching a missing ticket status only for matching, visible events", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  const p = { ...incoming, role: "admin", author: "Mira", body: "" };
  const type = "ticket_state_updated_by_admin";
  const long = "Waiting for the student's enrollment to be verified by the academic department.";
  fake.parts.push(
    {
      ...p,
      id: "a",
      type: "conversation_attribute_updated_by_admin",
      change: { kind: "field", field: "Next step", before: "Check ID", after: long },
    },
    {
      ...p,
      id: "b",
      type: "conversation_tags_updated",
      change: { kind: "tags", added: ["Blue", "Gold"], removed: ["Red"] },
    },
    { ...p, id: "c", type },
    { ...p, id: "d", type },
  );
  fake.related.push({
    externalId: "ticket:" + caseId,
    linked: true,
    kind: "ticket",
    state: "submitted",
    title: "Enrollment",
    version: 3,
  });
  fake.changes.push(
    { id: "c", at: p.at, type, change: { kind: "ticketStatus", before: "submitted", after: "resolved" } },
    { id: "d", at: p.at - 1, type, change: { kind: "ticketStatus", before: "unknown", after: "incorrect" } },
  );
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  const room = within(await screen().findByRole("region", { name: "Conversation" }));
  const events = await room.findByText(/Activity in Intercom · 4/);
  const requests = () => fake.calls.filter((c) => c.path === "activity");
  expect(requests()).toHaveLength(0);
  await click(events);
  expect(await room.findByText("Submitted → Resolved")).toBeTruthy();
  expect(requests()).toHaveLength(1);
  expect(room.queryByText(/incorrect/)).toBeNull();
  expect(room.getByText(/Added · Blue \+1 · Removed · Red/)).toBeTruthy();
  expect(room.queryByText(long)).toBeNull();
  await click(room.getByText("Next step"));
  expect(await room.findByText(long)).toBeTruthy();
  expect(room.getByText("Before")).toBeTruthy();
  expect(room.getByText("After")).toBeTruthy();
  await click(room.getByText("Ticket status updated"));
  expect(await room.findByText("Intercom did not include the values in this event.")).toBeTruthy();
});

test("email from text starts with no recipients or other conversation data and keeps changes through review", async () => {
  const api = createFakeApi();
  const f = sampleSupport(api);
  f.enableRouting();
  Object.assign(f.account.policy ?? {}, { rights: ["startConversation", "startEmail", "copies"] });
  f.account.dataFields = ["email"];
  f.parts.push(
    { ...incoming, id: "cust", body: "Public question" },
    { ...incoming, role: "admin", id: "note", type: "note", body: "Internal only" },
    { ...incoming, id: "hidden", redacted: true, body: "Private" },
    { ...incoming, id: "unknown", type: "internal_notice", body: "Keep this private" },
  );
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  const s = screen();
  const room = within(await s.findByRole("region", { name: "Conversation" }));
  await button("Use text in a new email", room);
  const editor = within(await s.findByRole("dialog"));
  expect(editor.getByDisplayValue("Public question")).toBeTruthy();
  expect(editor.queryByText("Internal only")).toBeNull();
  expect((editor.getByLabelText("Subject") as HTMLInputElement).value).toBe("");
  expect(editor.getByRole("button", { name: "Review" }).hasAttribute("disabled")).toBe(true);
  await edit(editor.getByLabelText("Find by name or email"), "Jas");
  await button(/Jas Student/, editor);
  await edit(editor.getByLabelText("Subject"), "Enquiry");
  await edit(editor.getByLabelText("Message"), "A public question");
  await button("Review", editor);
  const review = within(await s.findByRole("dialog"));
  expect(review.getByText(/A public question/)).toBeTruthy();
  await button("Cancel", review);
  expect(within(await s.findByRole("dialog")).getByDisplayValue("A public question")).toBeTruthy();
  expect(f.calls.some((c) => c.path === "execute")).toBe(false);
});
test("automated replies name the sender and stay visible between groups of Intercom activity", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  const bot = { ...incoming, role: "bot", author: "Mira", ai: true };
  fake.parts.push(
    { ...incoming, type: "source", body: "I need a receipt", id: "start" },
    { ...bot, body: "", type: "default_assignment", id: "routed" },
    { ...bot, body: "", type: "language_detection_details", id: "detected" },
    { ...bot, body: "Thanks, we received your question.", type: "sent", id: "ack" },
    { ...bot, body: "", type: "conversation_attribute_updated_by_admin", id: "field" },
    { ...bot, body: "", type: "ticket_state_updated_by_admin", id: "state" },
    { ...bot, body: "Do you have an order number?", id: "ask" },
    { ...bot, body: "Private context", type: "internal_note", id: "note" },
  );
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  const room = within(await screen().findByRole("region", { name: "Conversation" }));
  for (const body of ["Thanks, we received your question.", "Do you have an order number?"]) {
    const reply = (await room.findByText(body)).closest("article");
    expect(reply?.textContent).toContain("Mira");
    expect(reply?.textContent).toContain("Bot reply");
    expect(reply?.closest("details")).toBeNull();
  }
  expect(room.getByText("Private context").closest("article")?.textContent).toContain("Internal note");
  const groups = room.getAllByText(/Activity in Intercom · 2/);
  expect(groups).toHaveLength(2);
  expect(groups[0]?.closest("details")?.open).toBe(false);
  if (!groups[0]) throw Error("Missing event group");
  await click(groups[0]);
  expect(room.getByText("Language detected").closest("details")?.open).toBe(true);
  expect(groups[1]?.closest("details")?.open).toBe(false);
});

test("the inspector distinguishes linked tickets from contact history and opens the chosen record", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  fake.related.push(
    {
      externalId: "ticket:56",
      kind: "ticket",
      title: "Workbook",
      state: "submitted",
      version: 1,
      linked: true,
      contact: true,
    },
    { externalId: "300", kind: "conversation", title: "Reset my progress", state: "open", version: 1, contact: true },
    { externalId: "901", kind: "conversation", title: "Different contact", state: "open", version: 1 },
  );
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  const s = screen();
  await click(await s.findByText("Related cases"));
  const links = within(s.getByRole("region", { name: "Linked in Intercom" }));
  const contact = within(s.getByRole("region", { name: "Other Intercom cases for this contact" }));
  expect(links.getByRole("button", { name: /Workbook/ }).textContent).toContain("Ticket");
  expect(contact.queryByText("Workbook")).toBeNull();
  expect(s.queryByText("Different contact")).toBeNull();
  await button(/Reset my progress/, contact);
  await waitFor(() => expect(app.router.state.location.search).toMatchObject({ case: "300" }));
});

test("resizing follows the end or retains the message being read when earlier messages rewrap", async () => {
  const native = globalThis.ResizeObserver;
  let resize = () => {};
  globalThis.ResizeObserver = class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(element: Element) {
      if (element.classList.contains("sd-history")) resize = () => this.callback([], this as unknown as ResizeObserver);
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  try {
    const api = createFakeApi();
    const fake = sampleSupport(api);
    const heights = [100, 100, 100, 100];
    for (const i of heights.keys()) fake.parts.push({ ...incoming, id: String(i), body: `Question ${i}` });
    const app = await renderApp(`/org/${ORG_ID}/support${target}`, { api });
    await showIn(app.services, "en");
    const room = within(await screen().findByRole("region", { name: "Conversation" }));
    await room.findByRole("textbox", { name: "Reply" });
    const view = room.getByRole("region", { name: "Activity log" });
    let height = 180;
    let top = 0;
    const before = (index: number) => heights.slice(0, index).reduce((a, b) => a + b, 0);
    Object.defineProperties(view, {
      clientHeight: { get: () => height },
      scrollHeight: { get: () => before(heights.length) },
      scrollTop: {
        get: () => top,
        set: (value: number) => {
          top = Math.min(value, view.scrollHeight - height);
        },
      },
    });
    const rows = view.querySelectorAll(".sd-message-row");
    rows.forEach((row, i) => {
      row.getBoundingClientRect = () => new DOMRect(0, before(i) - top, 300, heights[i]);
    });
    resize();
    expect(top).toBe(220);
    // A scroll from the browser can precede the resize callback.
    height = 155;
    fireEvent.scroll(view);
    resize();
    expect(top).toBe(245);
    view.scrollTop = 130;
    fireEvent.scroll(view);
    heights[0] = 160;
    resize();
    expect(top).toBe(190);
    heights[0] = 60;
    resize();
    expect(top).toBe(90);
  } finally {
    globalThis.ResizeObserver = native;
  }
});

test("conversation display options hide system events and fold bots without hiding notes or customer messages", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  fake.parts.push(
    { ...incoming, id: "q", body: "Please help me" },
    { ...incoming, id: "a", body: "", role: "admin", type: "assignment", author: "Routing event" },
    { ...incoming, id: "b", body: "Automatic answer", role: "bot", ai: true },
    { ...incoming, id: "n", body: "Keep this note visible", role: "admin", type: "note" },
  );
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  const s = screen();
  const room = within(await s.findByRole("region", { name: "Conversation" }));
  expect(await room.findByText("Routing event")).toBeTruthy();
  const toggle = async (name: string) => {
    if (!s.queryByRole("menuitemcheckbox", { name }))
      await act(async () => fireEvent.keyDown(room.getByRole("button", { name: "Actions" }), { key: "ArrowDown" }));
    await click(await s.findByRole("menuitemcheckbox", { name }));
  };
  await toggle("Show conversation events");
  await toggle("Collapse bot messages");
  expect(room.queryByText("Routing event")).toBeNull();
  expect(room.getByText("Please help me")).toBeTruthy();
  expect(room.getByText("Keep this note visible")).toBeTruthy();
  expect(room.getByText("Automatic answer").closest("details")?.open).toBe(false);
  expect(fake.preferences.find((v) => v.kind === "preferences")).toMatchObject({
    data: { events: false, collapseBots: true },
  });
  expect(fake.calls.some((c) => c.path === "review" || c.path === "execute")).toBe(false);
});

test("queue sorting follows the provider order and preserves the selected direction across table and list", async () => {
  const { fake } = await start();
  const s = screen();
  const select = await s.findByRole("button", { name: /^Order ·/ });
  await act(async () => fireEvent.keyDown(select, { key: "ArrowDown" }));
  const order = await s.findByRole("menu", { name: /^Order/ });
  expect(
    within(order)
      .getAllByRole("menuitemradio")
      .map((option) => option.textContent),
  ).toEqual(["Date started", "Last activity", "Waiting since", "Next SLA", "Reply time", "Priority", "Snoozed until"]);
  await click(within(order).getByRole("menuitemradio", { name: "Waiting since" }));
  await click(s.getByRole("radio", { name: "Table view" }));
  const sort = async () => (await s.findByRole("columnheader", { name: "Last activity" })).getAttribute("aria-sort");
  expect(await sort()).toBe("none");
  await button("Last activity");
  expect(await sort()).toBe("descending");
  await button("Last activity");
  expect(await sort()).toBe("ascending");
  await click(s.getByRole("radio", { name: "List view" }));
  expect(s.getByRole("button", { name: /^Order ·/ }).textContent).toContain("Last activity");
  expect(fake.calls.filter((c) => c.path === "queue").at(-1)?.json).toMatchObject({
    sort: "activity",
    ascending: true,
  });
});

test("switching the view before personal preferences load never replaces a saved layout with defaults", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  const saved = {
    nav: true,
    details: false,
    columns: [212, 350, 266],
    hidden: ["links"],
    sections: ["contact"],
    sidebar: { hidden: ["created"], order: ["mentions", "all"], folders: [] },
  };
  fake.preferences.push({ kind: "preferences", owner: "operator", key: "ui", shared: false, data: saved });
  const first = Promise.withResolvers<void>();
  const request = api.supportDesk;
  api.supportDesk = async (...args) => {
    if (args[1][1] === "preferences" && !args[2]?.json) await first.promise;
    return request(...args);
  };
  const app = await renderApp("/org/" + ORG_ID + "/support", { api });
  await showIn(app.services, "en");
  const s = screen();
  await click(await s.findByRole("radio", { name: "Table view" }));
  expect(await s.findByRole("table", { name: "Conversations" })).toBeTruthy();
  expect(fake.calls.filter((c) => c.path === "preferences" && c.json)).toHaveLength(0);
  await act(async () => first.resolve());
  await settle(4);
  expect(fake.calls.filter((c) => c.path === "preferences" && !c.json)).toHaveLength(1);
  expect(fake.calls.find((c) => c.path === "preferences" && c.json)?.json).toEqual({
    kind: "preferences",
    data: { ...saved, table: true },
  });
  expect(s.getByRole("radio", { name: "Table view" }).getAttribute("aria-checked")).toBe("true");
  expect(s.queryByRole("button", { name: "Created by you" })).toBeNull();
});
test("an operator can reassign and disable shortcuts without bypassing the review or capturing text or open menus", async () => {
  const { fake } = await start(target);
  const s = screen();
  await s.findByRole("textbox", { name: "Reply" });
  const key = async (where: Element, key: string, ctrlKey = false, shiftKey = false) => {
    await act(async () => fireEvent.keyDown(where, { key, ctrlKey, shiftKey }));
  };
  const nav = within(await s.findByRole("navigation", { name: "Inboxes" }));
  await key(nav.getByRole("button", { name: "Manage" }), "ArrowDown");
  await key(document.body, "n");
  expect(s.queryByRole("textbox", { name: "Internal note", hidden: true })).toBeNull();
  await click(await s.findByRole("menuitem", { name: "Change shortcuts" }));
  const modal = within(await s.findByRole("dialog", { name: "Change shortcuts" }));
  const bind = async (name: string, choice: string) => {
    await key(modal.getByRole("combobox", { name }), "ArrowDown");
    const list = within(await s.findByRole("listbox", { name }));
    expect(list.queryByRole("option", { name: "R" })).toBeNull();
    await click(list.getByRole("option", { name: choice }));
  };
  await bind("Internal note", "Disabled");
  await bind("Close conversation", "N");
  await button("Save", modal);
  expect(fake.preferences.find((p) => p.kind === "preferences")).toMatchObject({
    shared: false,
    data: { shortcuts: { note: "", close: "N" } },
  });
  await key(await s.findByRole("textbox", { name: "Reply" }), "n");
  await key(document.body, "y", true, true);
  expect(fake.calls.some((c) => c.path === "review")).toBe(false);
  await key(document.body, "n");
  expect((await s.findByRole("dialog")).textContent).toContain("Close conversation");
  expect(fake.calls.filter((c) => c.path === "review")).toHaveLength(1);
  expect(fake.calls.some((c) => c.path === "execute")).toBe(false);
});
test("old width saves inherit the updated details order but keep hidden fields and skip unavailable panels when moving", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  const old = {
    nav: true,
    details: true,
    columns: [234, 335, 318],
    sections: ["contact", "panels", "details", "related", "links", "history"],
    hidden: ["related"],
  };
  fake.preferences.push({ kind: "preferences", owner: "operator", key: "ui", shared: false, data: old });
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  const s = screen();
  await s.findByRole("button", { name: "Layout" });
  const order = () =>
    Array.from(document.querySelectorAll(".sd-inspector > section > details > summary")).map((el) => el.textContent);
  expect(order()).toEqual(["Work links", "Conversation attributes", "Contact", "Activity log"]);
  await button("Layout");
  await button("Move up · Activity log");
  expect(order()).toEqual(["Work links", "Conversation attributes", "Activity log", "Contact"]);
  expect(fake.calls.filter((c) => c.path === "preferences" && c.json).at(-1)?.json).toMatchObject({
    kind: "preferences",
    data: {
      columns: old.columns,
      hidden: old.hidden,
      sectionsEdited: true,
      sections: ["panels", "links", "related", "details", "history", "contact"],
    },
  });
});

test("an operator who explicitly selects the former section order retains it", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  fake.preferences.push({
    kind: "preferences",
    owner: "operator",
    key: "ui",
    shared: false,
    data: {
      nav: true,
      details: true,
      columns: [212, 330, 288],
      sectionsEdited: true,
      sections: ["contact", "panels", "details", "related", "links", "history"],
      hidden: [],
    },
  });
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  await screen().findByRole("button", { name: "Layout" });
  expect(document.querySelector(".sd-inspector > section > details > summary")?.textContent).toBe("Contact");
});

test("a scoped operator gets neither supervisor reports nor a send review for an unresolved template", async () => {
  const api = createFakeApi();
  const f = sampleSupport(api);
  if (!f.account.policy) throw Error();
  f.account.policy.deskRole = "operator";
  f.account.policy.rights = ["tagCases"];
  const view = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(view.services, "en");
  const s = screen();
  const input = await s.findByRole("textbox", { name: "Reply" });
  expect(s.queryByRole("button", { name: "Dashboard" })).toBeNull();
  expect(s.queryByRole("button", { name: "Escalate" })).toBeNull();
  await edit(input, "Hello {{user.city}}");
  expect(s.getByText("Replace the remaining template fields")).toBeTruthy();
  expect(s.getByRole("button", { name: "Review · Reply" }).hasAttribute("disabled")).toBe(true);
  await edit(input, "Hello there");
  expect(s.queryByText("Replace the remaining template fields")).toBeNull();
  expect(s.getByRole("button", { name: "Review · Reply" }).hasAttribute("disabled")).toBe(false);
  expect(f.calls.some((c) => c.path === "review" || c.path === "execute")).toBe(false);
});

test("dashboard separates live load from period targets, can sort people and keeps the provider breakdown optional", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  fake.enableReports();
  const app = await renderApp("/org/" + ORG_ID + "/support?account=" + inboxId, { api });
  await showIn(app.services, "en");
  expect(fake.dayRequests).toEqual([]);
  await button("Dashboard");
  const dash = within(await screen().findByRole("dialog", { name: "Dashboard" }));
  const now = within(await dash.findByRole("region", { name: "Inbox now" }));
  for (const n of ["63", "36", "7", "26"]) expect(await now.findByText(n)).toBeTruthy();
  expect(await dash.findByText("14.3 min")).toBeTruthy();
  expect(dash.getByText("29 / 38")).toBeTruthy();
  expect(dash.getByText("76%")).toBeTruthy();
  expect(dash.getAllByRole("meter")).toHaveLength(3);
  const team = within(dash.getByRole("table", { name: "Teammates" }));
  expect(team.getAllByRole("row")[1]?.textContent).toContain("Ana QA");
  await button("Replies", team);
  expect(team.getAllByRole("row")[1]?.textContent).toContain("Mary QA");
  expect(team.getByTitle("Not available").textContent).toBe("—");
  expect(dash.queryByRole("table", { name: "Breakdown by Intercom inbox" })).toBeNull();
  await click(dash.getByText(/Breakdown by Intercom inbox/));
  expect(await dash.findByText("827")).toBeTruthy();
  expect(fake.calls.some((c) => c.path === "team-metrics")).toBe(false);
  await click(dash.getByText("Explore the period"));
  const distribution = within(await dash.findByRole("region", { name: "Explore the period" }));
  expect(distribution.getAllByRole("meter")).toHaveLength(6);
  const toggle = distribution.getByRole("combobox", { name: "Breakdown" });
  await act(async () => fireEvent.keyDown(toggle, { key: "ArrowDown" }));
  await click(await screen().findByRole("option", { name: "Ratings" }));
  expect(distribution.getAllByRole("meter")).toHaveLength(5);
  await click(dash.getByText("Live activity in Intercom"));
  const live = within(await dash.findByRole("table", { name: "Live activity in Intercom" }));
  expect(live.getByText("Mira")).toBeTruthy();
  expect(live.getByText("9")).toBeTruthy();
  expect(fake.calls.filter((c) => c.path === "team-metrics")).toHaveLength(1);
  await click(dash.getByRole("radio", { name: "7 days" }));
  expect(fake.dayRequests).toEqual([30, 7]);
  expect(fake.calls.filter((c) => c.path === "workload")).toHaveLength(1);
  await click(dash.getByRole("radio", { name: "30 days" }));
  expect(fake.dayRequests).toEqual([30, 7]);
});

test("a period without measurable responses is never shown as zero compliance or an attributed failure", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  fake.enableReports();
  fake.report.rows = [];
  fake.report.totals = {
    cases: 8,
    replies: 0,
    timely: 0,
    first: null,
    resolution: null,
    resolved: 0,
    onTarget: 0,
    overdue: 0,
    rating: null,
    positive: 0,
    stars: 0,
  };
  const app = await renderApp("/org/" + ORG_ID + "/support?account=" + inboxId, { api });
  await showIn(app.services, "en");
  await button("Dashboard");
  const dash = within(await screen().findByRole("dialog", { name: "Dashboard" }));
  expect(await dash.findByText(/No actions were confirmed here/)).toBeTruthy();
  expect(dash.queryByText("0%")).toBeNull();
  expect(dash.queryAllByRole("meter")).toHaveLength(0);
  expect(dash.getAllByText("No measurements").length).toBeGreaterThan(2);
  await click(dash.getByRole("radio", { name: "90 days" }));
  expect(fake.dayRequests).toEqual([30, 90]);
});

test("shared sender operators can set their availability and read only their own activity", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  fake.enableRouting();
  const app = await renderApp("/org/" + ORG_ID + "/support?account=" + inboxId, { api });
  await showIn(app.services, "en");
  expect(await screen().findByText("Your inbox")).toBeTruthy();
  await button(/Available.*1/);
  await button("Save", within(await screen().findByRole("dialog")));
  await waitFor(() => expect(fake.calls.some((v) => v.path === "availability")).toBe(true));
  await button("Dashboard");
  expect(await screen().findByText("My activity")).toBeTruthy();
  expect(screen().queryByText("Team activity")).toBeNull();
  expect(fake.calls.some((v) => v.path === "workload" || v.path === "execute")).toBe(false);
});

test("new message reviews preserve the contact and text on cancel and send only on explicit confirmation", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  fake.enableRouting();
  Object.assign(fake.account.policy ?? {}, { rights: ["startConversation"] });
  fake.account.dataFields = ["email"];
  const app = await renderApp("/org/" + ORG_ID + "/support?account=" + inboxId, { api });
  await showIn(app.services, "en");
  const s = screen();
  await button("New conversation");
  const editor = within(await s.findByRole("dialog"));
  await edit(editor.getByLabelText("Find by name or email"), "Jas");
  await button(/Jas Student/, editor);
  await edit(editor.getByLabelText("Subject"), "Your materials");
  await edit(editor.getByLabelText("Message"), "A fresh copy");
  await button("Review", editor);
  const review = within(await s.findByRole("dialog"));
  expect(review.getByText(/A fresh copy/)).toBeTruthy();
  await button("Cancel", review);
  const back = within(await s.findByRole("dialog"));
  expect(back.getByDisplayValue("Your materials")).toBeTruthy();
  expect(back.getByDisplayValue("A fresh copy")).toBeTruthy();
  expect(fake.calls.filter((c) => c.path === "execute")).toHaveLength(0);
  await button("Review", back);
  await button(/Send to customer/, within(await s.findByRole("dialog")));
  await waitFor(() => expect(s.queryByRole("dialog")).toBeNull());
  const confirms = fake.calls.filter((c) => c.path === "execute");
  expect(confirms).toHaveLength(1);
  expect(confirms[0]?.json).toMatchObject({
    request: {
      externalId: caseId,
      action: { body: "A fresh copy", channel: "in_app", contact: "p1", kind: "outbound", subject: "Your materials" },
    },
  });
});
test("closing a case opens the displayed successor only after explicit opt-in and a successful review", async () => {
  const { fake } = await start(target);
  const s = screen();
  await s.findByRole("textbox", { name: "Reply" });
  await button("Close conversation");
  const d = within(await s.findByRole("dialog"));
  await click(d.getByText("Open the next case after confirmation"));
  expect(fake.calls.filter((c) => c.path === "execute")).toHaveLength(0);
  await button(/Confirm/, d);
  await waitFor(() => expect(fake.calls.filter((c) => c.path === "execute")).toHaveLength(1));
  await waitFor(() => expect(fake.calls.filter((c) => c.path === "detail")).toHaveLength(2));
  expect(
    screen()
      .getByRole("button", { name: /Reset my progress/ })
      .closest("[aria-current]"),
  ).toBeTruthy();
});

test("only opening the active time report asks for team periods and includes just the finished time", async () => {
  const api = createFakeApi();
  const f = sampleSupport(api);
  if (!f.account.policy) throw Error();
  f.account.policy.deskRole = "supervisor";
  f.account.policy.rights = ["teamReports"];
  const app = await renderApp("/org/" + ORG_ID + "/support?account=" + inboxId + "&case=" + caseId, { api });
  await showIn(app.services, "en");
  const name = "Active time by team";
  const open = await screen().findByRole("button", { name });
  expect(f.calls.some((v) => v.path === "handling")).toBe(false);
  await click(open);
  const d = within(await screen().findByRole("dialog", { name }));
  expect(await d.findByText("In progress")).toBeTruthy();
  expect(d.getByText("Total for completed periods").parentElement?.textContent).toContain("8 min");
  expect(f.calls.filter((v) => v.path === "handling")).toHaveLength(1);
});
test("a supervisor can pick service time and reconsider without exporting a conversation", async () => {
  const api = createFakeApi();
  const f = sampleSupport(api);
  f.enableRouting();
  if (!f.account.service || !f.account.policy) throw Error("missing policy");
  const zone =
    Intl.DateTimeFormat().resolvedOptions().timeZone === "Europe/Paris" ? "America/Mexico_City" : "Europe/Paris";
  f.account.service.hours = { zone, days: [1, 2, 3, 4, 5], start: 540, end: 1020 };
  f.account.policy.deskRole = "supervisor";
  f.account.policy.rights = ["downloadCases"];
  const app = await renderApp("/org/" + ORG_ID + "/support?account=" + inboxId + "&case=" + caseId, { api });
  await showIn(app.services, "en");
  await button("Export conversations");
  const dialog = within(await screen().findByRole("dialog", { name: "Export conversations" }));
  await click(dialog.getByRole("combobox", { name: "Time zone" }));
  await click(await screen().findByRole("option", { name: zone }));
  expect(dialog.getByRole("combobox", { name: "Time zone" }).textContent).toContain(zone);
  expect(dialog.getByRole("button", { name: "Save PDF" })).toBeTruthy();
  expect(dialog.getByRole("button", { name: "Save TXT" })).toBeTruthy();
  expect(f.calls.filter((c) => c.path === "export")).toHaveLength(0);
});

test("private AI help stays out of the reply, explains what it reads and survives a visit to Details", async () => {
  const { fake } = await start(target, "es");
  const desk = screen();
  const draft = (await desk.findByRole("textbox", { name: "Responder" })) as HTMLTextAreaElement;
  await edit(draft, "Solo para el editor");
  await button("Escribir con IA");
  const help = () => within(desk.getByRole("region", { name: "Ayuda de IA" }));
  expect(fake.calls.filter((v) => v.path === "assistant")).toHaveLength(0);
  await button("Resumir el caso", help());
  expect(await help().findByText("Solo para ti")).toBeTruthy();
  expect(help().queryByRole("button", { name: /Usar en mi respuesta|Reemplazar el borrador/ })).toBeNull();
  await button("Más opciones de ayuda", help());
  await edit(help().getByRole("textbox", { name: "Preguntar en privado" }), "¿Qué falta?");
  await click(help().getByRole("checkbox", { name: "Incluir esta conversación" }));
  await button("Preguntar a la IA", help());
  expect(await help().findByText(/Ask for the date/)).toBeTruthy();
  await button("Detalles", within(desk.getByRole("complementary", { name: "Detalles" })));
  await button("Escribir con IA");
  expect(help().getByText(/Ask for the date/)).toBeTruthy();
  expect(draft.value).toBe("Solo para el editor");
  expect(fake.calls.filter((v) => v.path === "assistant").map((v) => v.json)).toEqual([
    { task: "summarize", text: "", language: "es", shareContext: true },
    { task: "mention", text: "¿Qué falta?", language: "es", shareContext: false },
  ]);
  expect(fake.calls.some((v) => v.path === "review" || v.path === "execute")).toBe(false);
});

test("instructions without the conversation can supply a reply language without sharing the customer's text", async () => {
  const { fake } = await start(target, "es");
  await screen().findByRole("textbox", { name: "Responder" });
  await button("Escribir con IA");
  const panel = within(screen().getByRole("region", { name: "Ayuda de IA" }));
  await button("Dar indicaciones", panel);
  await click(panel.getByRole("checkbox", { name: "Incluir esta conversación" }));
  expect(panel.getByRole("combobox", { name: "Idioma de la respuesta" }).textContent).toContain(
    "El de mis indicaciones",
  );
  expect(panel.getByRole("button", { name: "Sugerir una respuesta" }).hasAttribute("disabled")).toBe(true);
  await edit(panel.getByRole("textbox", { name: "¿Qué debe incluir la respuesta?" }), "Agradece la información.");
  await button("Sugerir una respuesta", panel);
  expect(fake.calls.filter((c) => c.path === "assistant").map((c) => c.json)).toEqual([
    {
      task: "draft",
      text: "Agradece la información.",
      language: "Keep the language of the supplied text",
      shareContext: false,
    },
  ]);
  expect(fake.calls.some((c) => c.path === "review" || c.path === "execute")).toBe(false);
});

test("keyboard access moves focus into help and a private shortcut cannot review the customer reply", async () => {
  const { fake } = await start(target);
  const draft = (await screen().findByRole("textbox", { name: "Reply" })) as HTMLTextAreaElement;
  await edit(draft, "Still editing.");
  draft.focus();
  await act(async () => fireEvent.keyDown(draft, { key: "j", ctrlKey: true }));
  const panel = within(await screen().findByRole("region", { name: "AI help" }));
  expect(document.activeElement).toBe(panel.getByRole("textbox", { name: "What should the reply cover?" }));
  await button("More ways to help", panel);
  const question = panel.getByRole("textbox", { name: "Ask a private question" });
  question.focus();
  await edit(question, "What else do we need?");
  await act(async () => fireEvent.keyDown(question, { key: "Enter", ctrlKey: true }));
  expect(await panel.findByText(/Ask for the date/)).toBeTruthy();
  expect(draft.value).toBe("Still editing.");
  expect(fake.calls.filter((c) => c.path === "assistant")).toHaveLength(1);
  expect(fake.calls.some((c) => c.path === "review" || c.path === "execute")).toBe(false);
});

test("the operator can opt into a human tone example without copying the example into their guidance", async () => {
  const api = createFakeApi();
  const f = sampleSupport(api);
  f.parts.push(
    { ...incoming, id: "question", body: "How do I start?" },
    { ...incoming, role: "admin", author: "Team", id: "approved", body: "We can work through it together." },
    { ...incoming, role: "admin", type: "note", id: "internal", body: "Escalate privately" },
    { ...incoming, role: "bot", ai: true, id: "automation", body: "Bot greeting" },
  );
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  const s = screen();
  await s.findByRole("textbox", { name: "Reply" });
  await button("Write with AI");
  const panel = within(s.getByRole("region", { name: "AI help" }));
  await button("Add instructions", panel);
  await click(panel.getByRole("combobox", { name: "Match the tone of an earlier reply" }));
  expect(s.queryByRole("option", { name: /Escalate privately|Bot greeting/ })).toBeNull();
  await click(await s.findByRole("option", { name: /We can work/ }));
  expect(panel.getByText(/already in the conversation/)).toBeTruthy();
  await button("Suggest a reply", panel);
  expect(f.calls.find((c) => c.path === "assistant")?.json).toMatchObject({
    task: "draft",
    shareContext: true,
    example: "approved",
    text: "",
  });
  expect(f.calls.some((c) => c.path === "execute")).toBe(false);
});
test("a draft started from the private summary uses the case and keeps the summary out of the reply", async () => {
  const { fake } = await start(target);
  const draft = (await screen().findByRole("textbox", { name: "Reply" })) as HTMLTextAreaElement;
  await button("Write with AI");
  const panel = within(screen().getByRole("region", { name: "AI help" }));
  await button("Summarize the case", panel);
  expect(panel.getByText("Case summary")).toBeTruthy();
  expect(fake.calls.filter((v) => v.path === "assistant")).toHaveLength(1);
  expect(panel.queryByRole("button", { name: "Use in my reply" })).toBeNull();
  await button("Suggest a reply", panel);
  expect(await panel.findByText("Here is how to find your receipt.")).toBeTruthy();
  expect(panel.queryByRole("button", { name: "Previous version" })).toBeNull();
  expect(draft.value).toBe("");
  expect(fake.calls.filter((v) => v.path === "assistant").at(-1)?.json).toEqual({
    task: "draft",
    text: "",
    shareContext: true,
    language: "Match the language of the latest customer message",
  });
  expect(fake.calls.some((v) => v.path === "review" || v.path === "execute")).toBe(false);
});

test("a rewrite has a previous version, with a separate undo for putting it in the editor", async () => {
  const { fake } = await start(target);
  const draft = (await screen().findByRole("textbox", { name: "Reply" })) as HTMLTextAreaElement;
  await edit(draft, "Look for a receipt.");
  await button("Write with AI");
  await button("Improve my draft");
  await button("Improve writing");
  await button("Shorter");
  expect(screen().getByText("Check your inbox.")).toBeTruthy();
  await button("Previous version");
  await button("Replace the reply draft");
  expect(draft.value).toBe("You can find your receipt in your inbox.");
  await button("Undo");
  expect(draft.value).toBe("Look for a receipt.");
  expect(fake.calls.filter((v) => v.path === "assistant").map((v) => v.json)).toEqual([
    {
      task: "improve",
      text: "Look for a receipt.",
      language: "Keep the language of the supplied text",
      shareContext: false,
    },
    {
      task: "improve",
      text: "You can find your receipt in your inbox.",
      language: "Keep the language of the supplied text",
      shareContext: false,
      rewrite: "shorter",
    },
  ]);
  expect(fake.calls.some((v) => v.path === "review" || v.path === "execute")).toBe(false);
});

test("a slow answer can be cancelled, retried on error and never overwrites a newer draft", async () => {
  const { fake } = await start(target);
  const draft = (await screen().findByRole("textbox", { name: "Reply" })) as HTMLTextAreaElement;
  let release: ((s: string) => void) | undefined;
  fake.assistant(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await button("Write with AI");
  await button("Suggest a reply");
  const waiting = within(screen().getByRole("region", { name: "AI help" }));
  expect(waiting.getByRole("status").getAttribute("aria-label")).toBe("Preparing a suggestion");
  await button("Cancel");
  fake.assistant(async () => {
    throw Error("private failure detail");
  });
  await button("Suggest a reply");
  expect(screen().getByRole("alert").textContent).toContain("Your draft is safe");
  fake.assistant(async () => "A new answer");
  await button("Try again");
  await act(async () => {
    release?.("Out of date");
  });
  await button("Use in my reply");
  expect(draft.value).toBe("A new answer");
  await edit(draft, "Newer local edit");
  expect(screen().queryByRole("button", { name: "Undo" })).toBeNull();
  expect(fake.calls.filter((v) => v.path === "assistant").length).toBe(3);
  expect(fake.calls.some((v) => v.path === "review" || v.path === "execute")).toBe(false);
});

test("a reply edited after opening the writing form is compared with the original, even before the AI starts", async () => {
  const { fake } = await start(target);
  const draft = (await screen().findByRole("textbox", { name: "Reply" })) as HTMLTextAreaElement;
  fake.assistant(async () => "Rewritten first version.");
  await edit(draft, "First version.");
  await button("Write with AI");
  const panel = within(screen().getByRole("region", { name: "AI help" }));
  await button("Improve my draft", panel);
  await edit(draft, "I checked again.");
  await button("Improve writing", panel);
  expect(await panel.findByText(/You edited your reply/)).toBeTruthy();
  expect(draft.value).toBe("I checked again.");
  await button("Replace the reply draft", panel);
  await button("Undo");
  expect(draft.value).toBe("I checked again.");
});

test("typing while AI prepares a suggestion keeps focus and undo restores the most recent draft", async () => {
  const { fake } = await start(target);
  const draft = (await screen().findByRole("textbox", { name: "Reply" })) as HTMLTextAreaElement;
  let finish!: (text: string) => void;
  fake.assistant(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await button("Write with AI");
  await button("Suggest a reply");
  draft.focus();
  await edit(draft, "I just checked our records.");
  await act(async () => finish("Please check your inbox."));
  const panel = within(screen().getByRole("region", { name: "AI help" }));
  expect(await panel.findByText(/You edited your reply/)).toBeTruthy();
  expect(document.activeElement).toBe(draft);
  await button("Translate", panel);
  await button("Previous version", panel);
  expect(panel.getByText("Please check your inbox.")).toBeTruthy();
  await button("Replace the reply draft", panel);
  await button("Undo");
  expect(draft.value).toBe("I just checked our records.");
  expect(fake.calls.filter((c) => c.path === "assistant")).toHaveLength(1);
  expect(fake.calls.some((c) => ["review", "execute"].includes(c.path))).toBe(false);
});

test("a withdrawn automatic suggestion and an answer arriving after a case change cannot be applied", async () => {
  const { app, fake } = await start(target);
  const desk = screen();
  await desk.findByRole("textbox", { name: "Reply" });
  const sync = async () => {
    await act(async () => {
      await app.services.queryClient.invalidateQueries({ queryKey: ["support-desk"] });
    });
    await settle(5);
  };
  fake.work.suggestion = { name: "Support assistant", text: "Preview this suggestion", at: new Date().toISOString() };
  await sync();
  await button("Review AI draft");
  expect(desk.getByText("Preview this suggestion")).toBeTruthy();
  fake.work.suggestion = null;
  await sync();
  expect(desk.queryByText("Preview this suggestion")).toBeNull();
  let finish!: (text: string) => void;
  fake.assistant(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await button("Suggest a reply");
  const row = fake.rows.find((v) => v.externalId === caseId);
  if (!row) throw Error("No case");
  row.version++;
  await sync();
  await act(async () => finish("Old response"));
  expect(desk.queryByText("Old response")).toBeNull();
  expect(desk.queryByRole("button", { name: "Use in my reply" })).toBeNull();
  expect(fake.calls.some((c) => ["review", "execute"].includes(c.path))).toBe(false);
});

test("an AI usage limit gives a clear explanation rather than inviting rapid retries", async () => {
  const { fake } = await start(target);
  await screen().findByRole("textbox", { name: "Reply" });
  fake.assistant(async () => {
    throw new ApiError(429, "limited", "provider detail");
  });
  await button("Write with AI");
  await button("Summarize the case");
  const panel = within(screen().getByRole("region", { name: "AI help" }));
  expect(panel.getByRole("alert").textContent).toContain("Try again later");
  expect(panel.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(panel.queryByText("provider detail")).toBeNull();
  await button("Back", panel);
  expect(panel.getByRole("button", { name: "Summarize the case" })).toBeTruthy();
});

test("no AI shortcut or pending draft is offered without the case assistance grant", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  const policy = fake.account.policy;
  if (!policy) throw Error("No policy");
  policy.grants = policy.grants.filter((g) => g !== "assist");
  fake.work.suggestion = { name: "Guide", text: "Another operator's draft", at: new Date().toISOString() };
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  const desk = screen();
  const draft = await desk.findByRole("textbox", { name: "Reply" });
  await act(async () => fireEvent.keyDown(draft, { key: "j", ctrlKey: true }));
  await settle(3);
  expect(desk.queryByRole("button", { name: /AI help|Write with AI|Review AI draft|^Translate$/ })).toBeNull();
  expect(desk.queryByRole("region", { name: "AI help" })).toBeNull();
  expect(fake.calls.some((c) => c.path === "assistant")).toBe(false);
});

test("the translation preview separates the selected message from the operator's unsent draft", async () => {
  const { fake } = await start(target, "es");
  const desk = screen();
  const draft = (await desk.findByRole("textbox", { name: "Responder" })) as HTMLTextAreaElement;
  await edit(draft, "Sigo trabajando");
  await button("Traducir");
  const help = within(await desk.findByRole("region", { name: "Ayuda de IA" }));
  expect((help.getByRole("textbox", { name: "Texto que quieres traducir" }) as HTMLTextAreaElement).value).toBe(
    "Where can I find a copy?",
  );
  expect(help.getByText("Español")).toBeTruthy();
  expect(fake.calls.some((c) => c.path === "assistant")).toBe(false);
  await button("Traducir", help);
  expect(await help.findByText("¿Dónde puedo encontrar el recibo?")).toBeTruthy();
  expect(fake.calls.find((c) => c.path === "assistant")?.json).toEqual({
    task: "translate",
    text: "Where can I find a copy?",
    language: "es",
    shareContext: false,
  });
  expect(help.queryByRole("button", { name: "Reemplazar el borrador de respuesta" })).toBeNull();
  expect(draft.value).toBe("Sigo trabajando");
});

test("the operator can choose a panel action to ask about before a separate human review", async () => {
  const api = createFakeApi();
  const fake = sampleSupport(api);
  fake.panel(async () => ({ entry: "receipt_summary", input: {}, result: { content: "", data: { plan: "Free" } } }));
  fake.panels[0]?.tools.push(
    { name: "resend", mode: "review", label: "Request a copy", fields: [] },
    { name: "restore", mode: "review", appOnly: true, label: "Restore", fields: [] },
  );
  const app = await renderApp("/org/" + ORG_ID + "/support" + target, { api });
  await showIn(app.services, "en");
  await button("Ask AI if this would help · Request a copy");
  expect(screen().queryByRole("button", { name: "Ask AI if this would help · Restore" })).toBeNull();
  expect(fake.calls.some((c) => c.path === "assistant")).toBe(false);
  await button("Ask AI");
  expect(screen().getByText(/Check the purchase date/)).toBeTruthy();
  expect(fake.calls.find((c) => c.path === "assistant")?.json).toEqual({
    task: "suggest",
    text: "",
    language: "en",
    shareContext: true,
    panel: { id: "sample", tool: "resend" },
  });
  expect(fake.calls.some((c) => ["panels/review", "panels/decision", "review", "execute"].includes(c.path))).toBe(
    false,
  );
});
