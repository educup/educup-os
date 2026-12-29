import { afterEach, expect, test } from "bun:test";
import { ApiError } from "@agenteschat/client";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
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
  expect(review.queryByText(/Private note|Check locally/)).toBeNull();
  expect(fake.calls.filter((c) => c.path === "execute")).toHaveLength(0);
  await button(/Send to customer/, review);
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
    await settle(5);
    expect(original).toBe(true);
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
  const preview = within(await desk.findByRole("dialog"));
  expect(preview.getByText("Your receipt is in your account.")).toBeTruthy();
  expect(draft.value).toBe("Existing operator draft");
  await button("Replace the reply draft", preview);
  expect(draft.value).toBe("Your receipt is in your account.");
  expect(fake.calls.some((c) => ["review", "execute"].includes(c.path))).toBe(false);
});

test("the name of a service policy is separate from its status and a missing local deadline", async () => {
  await start(target, "es");
  const view = screen();
  const policy = await view.findByText("Política de SLA");
  expect(policy.nextElementSibling?.textContent).toBe("Classroom");
  expect(view.getByText("Estado del SLA").nextElementSibling?.textContent).toBe("Activo");
  expect(view.queryByText("Plazo de respuesta")).toBeNull();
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
