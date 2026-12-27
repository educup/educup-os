import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { studioText } from "@agenteschat/client/lib/studio-words";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { digest, draftId, foo, head, sampleStudio } from "./fakes/studio";
import { renderApp, screen, settle, showIn } from "./render";

afterEach(() => cleanup());
const l = studioText("en");
const submit = async (name: string, at = screen()) => {
  const b = await at.findByRole("button", { name });
  await act(async () => {
    fireEvent.click(b);
  });
  await settle(3);
};
const edit = async (name: string, value: string) => {
  const input = await screen().findByRole("textbox", { name });
  await act(async () => {
    fireEvent.change(input, { target: { value } });
  });
  await settle(3);
};
async function open(suffix = "", enabled = true, canManage = true) {
  const api = createFakeApi(seedState({ authConfig: { workspaceApps: enabled } }));
  const { session, calls, app, draft } = sampleStudio(api, canManage);
  const rendered = await renderApp("/org/" + ORG_ID + "/apps" + suffix, { api });
  await showIn(rendered.services, "en");
  await settle(4);
  const refresh = async () => {
    await act(async () => {
      await rendered.services.queryClient.invalidateQueries({ queryKey: ["studio", ORG_ID] });
    });
    await settle(6);
  };
  return { session, calls, refresh, app, draft };
}
const view = (name: string) => "?app=" + foo + "&view=" + name;
test("Apps disabled makes no catalog requests, even from a direct link", async () => {
  const { calls } = await open(view("code"), false);
  expect(await screen().findByText(l("disabled"))).toBeTruthy();
  expect(calls).toHaveLength(0);
});
test("a run-only member cannot request source from a deep link", async () => {
  const { calls } = await open(view("code"), true, false);
  expect(await screen().findByText(l("notPublished"))).toBeTruthy();
  expect(calls.some((x) => x.action !== "catalog")).toBeFalse();
});
test("reviewing the project estimate does not create a project, repository or invoice", async () => {
  const { calls } = await open();
  await submit(l("newApp"));
  await edit(l("name"), "Example project");
  await submit(l("plan"));
  expect(await screen().findByRole("button", { name: l("create") })).toBeTruthy();
  expect(calls.filter((x) => x.action !== "catalog")).toMatchObject([
    { action: "plan", input: { name: "Example project", backend: "static" } },
  ]);
});
test("a draft comparison cannot accept a changed approval from a refreshed dialog", async () => {
  const { session, calls, refresh } = await open(view("changes") + "&draft=" + draftId);
  await submit(l("approve"));
  const dialog = within(await screen().findByRole("dialog"));
  expect(dialog.getAllByText(head)).toHaveLength(2);
  session.approved = true;
  session.revision = "d".repeat(64);
  await refresh();
  expect(await dialog.findByText(l("stale"))).toBeTruthy();
  expect((dialog.getByRole("button", { name: l("confirm") }) as HTMLButtonElement).disabled).toBeTrue();
  expect(calls.some((x) => ["approve", "accept", "work"].includes(x.action))).toBeFalse();
});
test("file contents are removed when membership is revoked", async () => {
  const { session, refresh } = await open(view("code") + "&draft=" + draftId + "&path=index.html");
  expect(await screen().findByText("private file")).toBeTruthy();
  session.access = false;
  await refresh();
  expect(await screen().findByText(l("missing"))).toBeTruthy();
  expect(document.body.textContent).not.toContain("private file");
});
test("publication requires the displayed release and a separate decision", async () => {
  const { session, refresh, calls } = await open(view("versions"));
  await submit(l("review"));
  const dialog = within(await screen().findByRole("dialog"));
  expect(dialog.getByText(digest)).toBeTruthy();
  expect(calls.some((x) => x.action === "publication")).toBeFalse();
  session.active = "another";
  await refresh();
  expect(await dialog.findByText(l("reviewChanged"))).toBeTruthy();
  expect((dialog.getByRole("button", { name: l("publishNow") }) as HTMLButtonElement).disabled).toBeTrue();
});

test("restoring a checkpoint stays bound to the head shown when the dialog opened", async () => {
  const { draft, calls, refresh } = await open(view("changes") + "&draft=" + draftId);
  draft.state = "active";
  await refresh();
  await submit(l("restore"));
  const dialog = within(await screen().findByRole("dialog"));
  draft.head = "d".repeat(64);
  await refresh();
  expect(await dialog.findByText(l("reviewChanged"))).toBeTruthy();
  expect((dialog.getByRole("button", { name: l("confirm") }) as HTMLButtonElement).disabled).toBeTrue();
  expect(calls.some((x) => x.action === "restore")).toBeFalse();
});
