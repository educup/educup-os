import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type RecordApp, rights, templates } from "@agenteschat/client/lib/studio-data";
import { studioText } from "@agenteschat/client/lib/studio-words";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle, showIn } from "./render";

afterEach(() => cleanup());
const l = studioText("en");
const foo = "858cd2e4-9f18-4661-95df-a22000b55d34",
  draftId = "92c75753-b422-4d2a-be4a-cdc313539939";
const main = "a".repeat(64),
  head = "b".repeat(64),
  digest = "c".repeat(64);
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
  const calls: { action: string; input: object }[] = [];
  const providers = {
    github: false,
    deployments: false,
    isolatedDevelopment: false,
    managedData: false,
    preview: "static",
    defaultFramework: "static",
    serviceOrigin: null,
    rates: { backend: 0, domain: 0, deploy: 0, sandbox: 0, build: 0 },
    regions: ["auto"],
  };
  const app: RecordApp = {
    appId: foo,
    category: "Example",
    name: "Time report",
    kind: "managed",
    head: main,
    rights: canManage ? [...rights] : ["run"],
    description: "Example app",
    audience: "workspace",
    revision: 1,
    releaseId: null,
    ownerId: "owner",
    template: "dashboard",
    backend: "static",
  };
  const draft = {
    appId: foo,
    draftId,
    base: main,
    head,
    state: "submitted",
    title: "Quick update",
    branch: "draft",
    ownerId: "owner",
    editable: true,
    conflicts: [],
    runtime: "stopped",
    updatedAt: "2026-12-27T00:00:00Z",
  };
  const setup = {
    providers,
    region: "auto",
    requiresReview: true,
    creationCents: 0,
    repositoryOwner: null,
    managedSource: true,
    requiresSpendApproval: false,
    hostingEstimateRequired: false,
    warnings: [],
  };
  const session = { access: true, revision: digest, approved: false, active: null as string | null };
  const request = {
    jobId: "sample",
    state: "approval",
    kind: "publish",
    estimatedCents: 0,
    previous: null,
    version: main,
    approval: "proof",
    digest,
    updatedAt: draft.updatedAt,
  };
  api.studio = async <T,>(org: string, action: string, input: object = {}) => {
    expect(org).toEqual(ORG_ID);
    calls.push({ action, input });
    const args = input as Record<string, unknown>;
    if (action === "catalog") {
      const items = session.access && args.filter !== "pinned" ? [app] : [];
      return {
        items,
        canCreate: canManage,
        total: items.length,
        next: null,
        manageLinks: false,
        region: "auto",
        review: true,
        providers,
        templates,
      } as T;
    }
    if (!session.access) throw new Error("revoked");
    switch (action) {
      case "plan":
        return setup as T;
      case "context":
        return app as T;
      case "drafts":
        return [draft] as T;
      case "history":
        return {
          items: [
            {
              draftId,
              sha: main,
              parent: null,
              message: "First version",
              author: "author",
              createdAt: draft.updatedAt,
            },
          ],
          next: null,
        } as T;
      case "review":
        return {
          currentMain: main,
          candidate: head,
          base: main,
          head,
          draftId,
          conflicts: [],
          changed: ["index.html"],
          changedCount: 1,
          independentReview: false,
          status: "ready",
          digest: session.revision,
          approved: session.approved,
          review: [],
          migrations: [],
        } as T;
      case "changes":
        return {
          items: [{ path: "index.html", before: main, after: head }],
          total: 1,
          next: null,
          before: { content: "from" },
          after: { content: "to" },
        } as T;
      case "tree":
        return { items: [{ path: "index.html", hash: head, bytes: 12 }], total: 1, next: null } as T;
      case "read":
        return { path: "index.html", content: "private file", size: 12, hash: head, next: null } as T;
      case "releases":
        return { active: session.active, versions: [], releases: [], jobs: [request], next: null } as T;
      case "approve":
      case "publication":
        return {} as T;
      default:
        throw new Error("Unexpected operation " + action);
    }
  };
  const rendered = await renderApp("/org/" + ORG_ID + "/apps" + suffix, { api });
  await showIn(rendered.services, "en");
  await settle(4);
  const refresh = async () => {
    await act(async () => {
      await rendered.services.queryClient.invalidateQueries({ queryKey: ["studio", ORG_ID] });
    });
    await settle(6);
  };
  return { session, calls, refresh, app };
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
  expect(await dialog.findByText(l("stale"))).toBeTruthy();
  expect((dialog.getByRole("button", { name: l("publishNow") }) as HTMLButtonElement).disabled).toBeTrue();
});
