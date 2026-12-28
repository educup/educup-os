import { afterEach, expect, test } from "bun:test";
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
  await edit(reply, "For the customer");
  await button("Internal note");
  await edit(await desk.findByRole("textbox", { name: "Internal note" }), "Private note");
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
test("revoked access drops the conversation and its customer data on refresh", async () => {
  const { fake } = await start(target);
  const s = screen();
  await s.findByRole("textbox", { name: "Reply" });
  fake.revoke();
  await button("Refresh", within(s.getByRole("heading", { name: "Support", level: 1 }).parentElement as HTMLElement));
  expect(await s.findByText(/Ask the workspace administrator/)).toBeTruthy();
  expect(s.queryByRole("textbox", { name: "Reply" })).toBeNull();
  expect(document.body.textContent).not.toContain("Missing course receipt");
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
  const source = fake.rows.find((r) => r.externalId === caseId);
  if (!source) throw Error("Missing source");
  source.version++;
  await act(async () => {
    await app.services.queryClient.invalidateQueries({ queryKey: ["support-desk"] });
  });
  await settle(6);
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
