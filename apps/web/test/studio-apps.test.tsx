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
  expect(screen().getByText(l("advanced")).closest("details")?.open).toBeFalse();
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
  expect(dialog.getByText(l("workspace"))).toBeTruthy();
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

test("a workspace owner reviews the single installation and monthly limit before opt-in", async () => {
  const { calls } = await open("?settings=workspace");
  const dialog = within(await screen().findByRole("dialog"));
  expect(await dialog.findByText(l("internalScope"))).toBeTruthy();
  const budget = (await dialog.findByRole("spinbutton", { name: l("budget") })) as HTMLInputElement;
  expect(budget.value).toBe("0");
  await submit(l("reviewDefaults") + " · example", dialog);
  expect(budget.value).toBe("4500");
  expect(calls.some((x) => x.action === "policy")).toBeFalse();
  await act(async () => {
    fireEvent.change(budget, { target: { value: "4501" } });
  });
  expect((dialog.getByRole("button", { name: l("save") }) as HTMLButtonElement).disabled).toBeTrue();
  await act(async () => {
    fireEvent.change(budget, { target: { value: "4400" } });
  });
  await submit(l("save"), dialog);
  expect(calls.filter((x) => x.action === "policy").map((x) => x.input)).toEqual([
    {
      expected: 0,
      appLimit: 10,
      budgetCents: 4400,
      installationId: "17",
      repositoryOwner: "example",
      membersCreate: false,
      automatic: false,
      review: true,
      region: "auto",
    },
  ]);
});
test("workspace settings never auto-select one of several installations or appear to regular members", async () => {
  const { session, refresh, calls } = await open("?settings=workspace");
  const dialog = within(await screen().findByRole("dialog"));
  session.installations.push({ id: "18", owner: "another" });
  await refresh();
  expect(dialog.queryByText(new RegExp(l("reviewDefaults")))).toBeNull();
  expect(calls.some((x) => x.action === "policy")).toBeFalse();
  cleanup();
  const member = await open("?settings=workspace", true, false);
  expect(screen().queryByRole("dialog")).toBeNull();
  expect(member.calls.some((x) => x.action === "repository-options")).toBeFalse();
});
test("usage changes update the two budget warnings without a reload", async () => {
  const { session, refresh } = await open(view("overview"));
  expect(await screen().findByText(l("workspaceNear"))).toBeTruthy();
  session.workspaceAlert = "limit";
  session.appAlert = "near_limit";
  await refresh();
  expect(screen().queryByText(l("workspaceNear"))).toBeNull();
  expect(await screen().findByText(l("workspaceFull"))).toBeTruthy();
  expect(await screen().findByText(l("appNear"))).toBeTruthy();
  session.workspaceAlert = "disabled";
  session.appAlert = "disabled";
  await refresh();
  expect(await screen().findByText(l("workspaceNoBudget"))).toBeTruthy();
  expect(screen().queryByText(l("appNoBudget"))).toBeNull();
});

test("a stopped preview asks for its exact cost, follows a single job and stays on the draft", async () => {
  const { session, calls, refresh, draft } = await open(view("preview") + "&draft=" + draftId);
  draft.state = "active";
  session.providers.isolatedDevelopment = true;
  await refresh();
  await submit(l("phoneWidth"));
  expect(await screen().findByRole("button", { name: l("fitWidth") })).toBeTruthy();
  await submit(l("livePreview") + " · " + l("stopped") + " · $0.05");
  const review = l("livePreview") + " · " + l("previewReview");
  await submit(review);
  expect(await screen().findByRole("dialog")).toBeTruthy();
  session.previewJob.estimate = "revised";
  session.previewJob.estimatedCents = 6;
  await refresh();
  expect(screen().queryByRole("dialog")).toBeNull();
  expect(calls.some((c) => c.action === "spend")).toBeFalse();
  await submit(review);
  await submit(l("approve") + " · $0.06", within(await screen().findByRole("dialog")));
  expect(calls.filter((c) => c.action === "spend").map((c) => c.input)).toEqual([
    { appId: foo, jobId: "preview-open", approval: "revised", approve: true },
  ]);
  expect(
    (await screen().findByRole("button", { name: l("livePreview") + " · " + l("preparingPreview") })).hasAttribute(
      "disabled",
    ),
  ).toBeTrue();
  session.previewJob.state = "ready";
  draft.runtime = "ready";
  await refresh();
  expect(await screen().findByRole("button", { name: l("livePreview") + " · " + l("ready") })).toBeTruthy();
  expect(calls.filter((c) => c.action === "work")).toHaveLength(1);
  expect(calls.some((c) => c.action === "live-preview")).toBeFalse();
});

test("a reviewer can open a submitted draft from its preview and find releases after integration", async () => {
  const { app, draft, refresh, calls } = await open(view("preview") + "&draft=" + draftId);
  await submit(l("reviewChanges"));
  expect(calls.some((c) => c.action === "review")).toBeTrue();
  draft.state = "accepted";
  app.releaseStage = "accepted";
  await refresh();
  await submit(l("viewReleases"));
  expect(calls.some((c) => c.action === "releases")).toBeTrue();
  expect(calls.some((c) => c.action === "publication" || c.action === "publish")).toBeFalse();
});
