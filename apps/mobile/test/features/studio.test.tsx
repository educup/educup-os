import { expect, test } from "bun:test";
import type { Address } from "@agenteschat/client/lib/studio-data";
import { studioText } from "@agenteschat/client/lib/studio-words";
import { digest, draftId, foo, sampleStudio } from "../../../web/test/fakes/studio";
import { on, press, pressable, pull, seedState, show } from "../render";

const { AppScreen } = await import("../../src/features/studio/AppScreen");
const { MoreScreen } = await import("../../src/features/workspace/Screens");
const l = studioText("en");
const source: Address = { app: foo, view: "code", draft: draftId, path: "index.html" };
async function start(address: Address, manage = true, enabled = true) {
  let fixture!: ReturnType<typeof sampleStudio>;
  await show(<AppScreen address={address} />, {
    state: seedState({ authConfig: { workspaceApps: enabled } }),
    server(api) {
      fixture = sampleStudio(api, manage);
    },
  });
  return fixture;
}

test("a disabled phone route does not query the private catalog", async () => {
  const { calls } = await start(source, true, false);
  expect(on().getByText(l("disabled"))).toBeTruthy();
  expect(calls).toEqual([]);
});
test("a run-only member follows a draft link without reading a source file", async () => {
  const { calls } = await start(source, false);
  expect(on().getByText(l("notPublished"))).toBeTruthy();
  expect(calls.some((c) => ["drafts", "read", "tree", "history"].includes(c.action))).toBeFalse();
});
test("a phone refresh removes an open file after access is revoked", async () => {
  const { session, calls } = await start(source);
  expect(on().getByText(/private file/)).toBeTruthy();
  expect(calls.find((c) => c.action === "read")?.input).toMatchObject({ appId: foo, path: "index.html" });
  session.access = false;
  await pull();
  expect(on().queryByText(/private file/)).toBeNull();
  expect(on().getByText(l("missing"))).toBeTruthy();
});
test("a release needs a second phone action and an unchanged version", async () => {
  const { session, calls } = await start({ app: foo, view: "versions" });
  await press(l("review"));
  expect(on().getByText(new RegExp(digest))).toBeTruthy();
  expect(pressable(l("publishNow"))).toBeTruthy();
  session.active = "another";
  await pull();
  expect(on().getByText(l("reviewChanged"))).toBeTruthy();
  expect(pressable(l("publishNow"))).toBeFalsy();
  expect(calls.some((c) => c.action === "publication")).toBeFalse();
});

test("a refresh cannot restore an old version over new edits", async () => {
  const { draft, calls } = await start({ app: foo, view: "changes", draft: draftId });
  draft.state = "active";
  await pull();
  await press(/First version/);
  await press(l("restore"));
  expect(pressable(l("confirm"))).toBeTruthy();
  draft.head = "e".repeat(64);
  await pull();
  expect(on().getByText(l("reviewChanged"))).toBeTruthy();
  expect(pressable(l("confirm"))).toBeFalsy();
  expect(calls.some((c) => c.action === "restore")).toBeFalse();
});

test("the bottom More tab exposes workspace apps separately from the existing app store", async () => {
  await show(<MoreScreen />, { state: seedState({ authConfig: { workspaceApps: true } }) });
  expect(pressable("Apps")).toBeTruthy();
  expect(pressable("App Store")).toBeTruthy();
  expect(pressable(/Support/)).toBeTruthy();
});
test("disabling workspace apps retains the existing app store in More", async () => {
  await show(<MoreScreen />, { state: seedState({ authConfig: { workspaceApps: false } }) });
  expect(pressable("Apps")).toBeFalsy();
  expect(pressable("App Store")).toBeTruthy();
});

test("a stale restore refreshes immediately without repeating the write", async () => {
  const { draft, calls } = await start({ app: foo, view: "changes", draft: draftId });
  draft.state = "active";
  await pull();
  await press(l("restoreBase"));
  expect(pressable(l("confirm"))).toBeTruthy();
  const original = draft.head;
  draft.head = "c".repeat(64);
  await press(l("confirm"));
  expect(on().getByText(l("reviewChanged"))).toBeTruthy();
  expect(pressable(l("confirm"))).toBeFalsy();
  expect(calls.filter((c) => c.action === "restore").map((x) => x.input)).toEqual([
    { appId: foo, draftId, expected: original, target: draft.base },
  ]);
});

test("the activity view shows both budget alerts only with spending access", async () => {
  const { session, calls } = await start({ app: foo, view: "logs" });
  expect(on().getByText(l("workspaceNear"))).toBeTruthy();
  expect(calls.some((c) => c.action === "usage")).toBeTrue();
  session.workspaceAlert = "ok";
  session.appAlert = "limit";
  await pull();
  expect(on().getByText(l("appFull"))).toBeTruthy();
  expect(on().queryByText(l("workspaceNear"))).toBeNull();
});
test("a run-only account cannot load estimates from an activity link", async () => {
  const { calls } = await start({ app: foo, view: "logs" }, false);
  expect(calls.some((c) => c.action === "usage" || c.action === "jobs")).toBeFalse();
});

test("a phone can return to a pending preview, review its cost and wait without creating another session", async () => {
  const { session, calls, draft } = await start({ app: foo, view: "preview", draft: draftId });
  draft.state = "active";
  session.providers.isolatedDevelopment = true;
  session.previewJob.state = "approval";
  await pull();
  await press(l("previewReview"));
  expect(calls.some((c) => c.action === "spend")).toBeFalse();
  await press(l("approve") + " · $0.05");
  expect(calls.filter((c) => c.action === "spend").map((c) => c.input)).toEqual([
    { appId: foo, jobId: "preview-open", approval: "initial", approve: true },
  ]);
  expect(on().getByText(l("preparingPreview"))).toBeTruthy();
  session.previewJob.state = "ready";
  draft.runtime = "ready";
  await pull();
  expect(pressable(l("openPreview"))).toBeTruthy();
  expect(calls.some((c) => c.action === "work" || c.action === "live-preview")).toBeFalse();
});

test("the More tab limits support to operators and workspace managers", async () => {
  const state = seedState();
  if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
  await show(<MoreScreen />, { state });
  expect(pressable(/Support/)).toBeFalsy();
});
test("a mapped member can find Support on the More tab", async () => {
  const state = seedState();
  if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
  await show(<MoreScreen />, {
    state,
    server(api) {
      const overview = api.orgs.overview;
      api.orgs.overview = async (...a) => ({ ...(await overview(...a)), support: true });
    },
  });
  expect(pressable(/Support/)).toBeTruthy();
});
