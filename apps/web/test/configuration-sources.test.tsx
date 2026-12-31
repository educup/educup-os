import { afterEach, expect, jest, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type ApiClient, ApiError } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ORG_ID } from "./fake-api";
import { fakeConfiguration } from "./fakes/configuration";
import { configurationLibrary, type LibraryLook, MANY_RESOURCES, RESOURCES } from "./fakes/configuration-library";
import { renderApp, screen, settle, showIn } from "./render";

afterEach(() => cleanup());
const click = async (element: Element) => {
  await act(async () => fireEvent.click(element));
  await settle(3);
};
/** The dialog in front: a question stands over the source it asks about. */
const dialog = () => within(screen().getAllByRole("dialog").at(-1) as HTMLElement);
const press = async (name: string | RegExp) => click(await dialog().findByRole("button", { name }));
const type = async (name: string, value: string) => {
  await act(async () => fireEvent.change(dialog().getByLabelText(name), { target: { value } }));
  await settle(1);
};
async function open(configuration: ApiClient["configuration"], lang: "en" | "es" = "en") {
  const api = createFakeApi();
  api.configuration = configuration;
  const r = await renderApp(`/org/${ORG_ID}/skills`, { api });
  await showIn(r.services, lang);
  await click(
    await screen().findByRole("button", { name: lang === "en" ? "Configuration sources" : "Fuentes de configuración" }),
  );
  await screen().findByRole("dialog");
}
async function start(lang: "en" | "es") {
  const fake = fakeConfiguration(ADA_ID);
  await open(fake.configuration, lang);
  await press(/^Editorial/);
  return fake.calls;
}
/** The made-up library with the source `Product team skills` open. */
async function library(look: LibraryLook = {}, wrap = (own: ApiClient["configuration"]) => own) {
  const fake = configurationLibrary(ADA_ID, look);
  await open(wrap(fake.configuration));
  await press(/^Product team skills/);
  return fake.calls;
}
const clipboard = (writeText: (text: string) => Promise<void>) =>
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

test("owners compare the proposed and active versions before approving the exact digest", async () => {
  const calls = await start("en");
  await press(/^Review changes/);
  await press(/^careers/);
  const change = await dialog().findByRole("group", { name: "SKILL.md" });
  expect(change.textContent).toMatch(/Removed\s*Start with a question\./);
  expect(change.textContent).toMatch(/Added\s*Start with an example\./);
  await press("Back");
  await press("Approve plan");
  expect(calls.every((c) => c.method === "GET")).toBe(true);
  expect(dialog().getByText(new RegExp("d".repeat(64)))).toBeTruthy();
  await press("Approve plan");
  expect(calls.find((c) => c.segments.at(-1) === "review")?.body).toEqual({
    planId: "weekly",
    manifestDigest: `sha256:${"d".repeat(64)}`,
  });
});

test("access stays off until saved, and a credential nobody copied is not lost without a word", async () => {
  const calls = await start("es");
  await press("Agentes");
  await press(/Ada/);
  await click(await dialog().findByRole("checkbox", { name: "Instrucciones" }));
  expect(calls.some((c) => c.method === "PUT")).toBe(false);
  await press("Guardar cambios");
  expect(calls.find((c) => c.method === "PUT")?.body).toEqual({
    baseRevision: 2,
    preferences: { inherit: ["instructions"], overrides: {} },
  });
  await press("Ajustes");
  await press("Crear credencial");
  await press("Crear credencial");
  expect(await dialog().findByText("one-time-example")).toBeTruthy();
  await press("Listo");
  await press("Volver a la credencial");
  expect(dialog().getByText("one-time-example")).toBeTruthy();
  const copied: string[] = [];
  clipboard(async (text) => void copied.push(text));
  await press("Copiar");
  expect(copied).toEqual(["one-time-example"]);
  expect(dialog().getByRole("button", { name: "Copiado" })).toBeTruthy();
  await press("Listo");
  expect(screen().queryByText("one-time-example")).toBeNull();
  expect(calls.filter((c) => c.segments.at(-1) === "credentials")).toHaveLength(1);
});

test("a copy that did not reach the clipboard never reads as copied", async () => {
  await library();
  clipboard(async () => {
    throw new Error("denied");
  });
  await press("Copy");
  expect((await dialog().findByRole("alert")).textContent).toContain("could not be copied");
  expect(dialog().queryByRole("button", { name: "Copied" })).toBeNull();
});

test("a refused save keeps what was written and offers it again", async () => {
  let refuse = true;
  const calls = await library({ fails: (key) => key === "PATCH" && refuse });
  await press("Settings");
  await type("Source name", "Product skills");
  await press("Save changes");
  expect(await dialog().findByRole("alert")).toBeTruthy();
  expect(dialog().getByLabelText<HTMLInputElement>("Source name").value).toBe("Product skills");
  refuse = false;
  await press("Save changes");
  expect(calls.filter((c) => c.method === "PATCH").at(-1)?.body).toEqual({ name: "Product skills" });
});

test("leaving with something unsaved asks, and staying keeps it", async () => {
  const calls = await library();
  await press("Settings");
  await type("Source name", "Product skills");
  await press("History");
  await press("Keep editing");
  expect(dialog().getByLabelText<HTMLInputElement>("Source name").value).toBe("Product skills");
  await press("Close");
  await press("Discard changes");
  expect(screen().queryByRole("dialog")).toBeNull();
  expect(calls.some((c) => c.method !== "GET")).toBe(false);
});

test("pausing beside an unsaved name does not throw the name away", async () => {
  const calls = await library();
  await press("Settings");
  await type("Source name", "Product skills");
  await press("Pause");
  expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ enabled: false });
  expect(dialog().getByLabelText<HTMLInputElement>("Source name").value).toBe("Product skills");
});

test("a replacement never lends its permissions or duration to another source", async () => {
  const calls = await library({ status: { credential: { expiresAt: "2099-01-01", scopes: ["read", "mcp:sync"] } } });
  await press("Settings");
  await press("Replace credential");
  const enabled = (name: string) => dialog().getByRole("checkbox", { name }).getAttribute("aria-checked");
  expect(enabled("Publish MCP definitions")).toBe("true");
  await type("Days until it expires", "14");
  await press("Back");
  await press("Discard changes");
  await press("Back");
  await press(/^New publisher/);
  await press("Create credential");
  expect(enabled("Publish MCP definitions")).toBe("false");
  expect(enabled("Publish skills")).toBe("true");
  expect(dialog().getByLabelText<HTMLInputElement>("Days until it expires").value).toBe("30");
  expect(calls.every((c) => c.method === "GET")).toBe(true);
});

test("a slow refresh keeps the form visible but stops edits that its answer would replace", async () => {
  let slow = false;
  const held = Promise.withResolvers<void>();
  await library({}, (own) => async (org, segments, o) => {
    if (slow) await held.promise;
    return own(org, segments, o);
  });
  await press("Settings");
  slow = true;
  await press("Refresh");
  const name = () => dialog().getByLabelText<HTMLInputElement>("Source name");
  expect(name().value).toBe("Product team skills");
  // happy-dom does not report the disabled state of a field inside a disabled fieldset.
  expect(name().closest("[disabled]")).toBeTruthy();
  await act(async () => held.resolve());
  await settle(3);
  expect(name().closest("[disabled]")).toBeNull();
  await type("Source name", "It kept my edit");
  expect(name().value).toBe("It kept my edit");
});

test("a refresh that fails leaves what was read, with a way to try again", async () => {
  let down = false;
  await library({ fails: () => down });
  await press("History");
  down = true;
  await press("Refresh");
  expect(await dialog().findByRole("alert")).toBeTruthy();
  expect(dialog().getByText("Revision 11")).toBeTruthy();
  down = false;
  await press("Try again");
  expect(dialog().queryByRole("alert")).toBeNull();
  expect(dialog().getByText("Revision 11")).toBeTruthy();
});

test("a source that is gone does not stay on screen", async () => {
  let gone = false;
  await library({}, (own) => async (org, segments, o) => {
    if (gone && segments.length) throw new ApiError(404, "not_found", "Not found.");
    return own(org, segments, o);
  });
  gone = true;
  await press("Refresh");
  expect(await dialog().findByText(/no longer available/)).toBeTruthy();
  expect(dialog().queryByText("Last successful sync")).toBeNull();
});

test("an answer that comes late never replaces the page open now", async () => {
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await library({}, (own) => async (org, segments, o) => {
    if (segments[1] === "resources") await held;
    return own(org, segments, o);
  });
  await press("Resources");
  expect(dialog().queryByText("No resources yet")).toBeNull();
  await press("History");
  expect(await dialog().findByText("Revision 11")).toBeTruthy();
  await act(async () => answer());
  await settle(3);
  expect(dialog().getByText("Revision 11")).toBeTruthy();
  expect(dialog().queryByText("house-style")).toBeNull();
});

test("a source is created once, however many times the button is pressed", async () => {
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const fake = configurationLibrary(ADA_ID);
  await open(async (org, segments, o) => {
    const result = await fake.configuration(org, segments, o);
    if (o?.method !== "POST") return result as never;
    await held;
    return { id: "00000000-0000-4000-8000-000000000003" } as never;
  });
  await press("Add a source");
  await type("Source name", "Field notes");
  const button = dialog().getByRole("button", { name: "Create source" });
  await act(async () => {
    fireEvent.click(button);
    fireEvent.click(button);
  });
  await act(async () => fireEvent.keyDown(dialog().getByLabelText("Source name"), { key: "Enter" }));
  await act(async () => answer());
  await settle(3);
  expect(fake.calls.filter((c) => c.method === "POST")).toHaveLength(1);
  expect(await dialog().findByText("Independent copy")).toBeTruthy();
});

test("a filtered list is found as it was left after opening one of its resources", async () => {
  const calls = await library();
  await press(/^MCP servers/);
  expect(await dialog().findByText("issue-tracker")).toBeTruthy();
  expect(dialog().queryByText("house-style")).toBeNull();
  await press(/^issue-tracker/);
  await dialog().findByText("Files");
  await press("Back");
  expect(await dialog().findByText("issue-tracker")).toBeTruthy();
  expect(dialog().queryByText("house-style")).toBeNull();
  expect(calls.some((c) => c.method !== "GET")).toBe(false);
});

test("back from the second page keeps the resources already found in this revision", async () => {
  await library({}, (own) => async (org, segments, o) => {
    const page = await own<{ items: { resourceId: string }[]; nextCursor: string | null }>(org, segments, o);
    if (segments[1] !== "resources" || segments[2]) return page as never;
    const later = o?.query?.cursor !== undefined;
    return {
      items: later ? page.items.slice(2) : page.items.slice(0, 2),
      nextCursor: later ? null : page.items[1]?.resourceId,
    } as never;
  });
  await press("Resources");
  await press("Load more");
  await press(/^house-style/);
  await dialog().findByText("Files");
  await press("Back");
  expect(await dialog().findByText("house-style")).toBeTruthy();
  expect(dialog().getByText("code-review")).toBeTruthy();
  expect(dialog().queryByRole("button", { name: "Load more" })).toBeNull();
});

test("more of the history goes under what is there", async () => {
  await library({}, (own) => async (org, segments, o) => {
    const page = await own<{ items: { revision: number }[]; nextCursor: number | null }>(org, segments, o);
    if (segments[1] !== "history") return page as never;
    const later = o?.query?.cursor !== undefined;
    return {
      items: page.items.filter((v) => (later ? v.revision < 11 : v.revision >= 11)),
      nextCursor: later ? null : 11,
    } as never;
  });
  await press("History");
  expect(dialog().queryByText("Revision 10")).toBeNull();
  await press("Load more");
  expect(await dialog().findByText("Revision 10")).toBeTruthy();
  expect(dialog().getByText("Revision 12")).toBeTruthy();
  expect(dialog().queryByRole("button", { name: "Load more" })).toBeNull();
});

test("a plan with problems says why it cannot be approved", async () => {
  await library({ review: { conflicts: [{ kind: "skill", id: "incident-summary", reason: "name_in_use" }] } });
  await press(/^Review changes/);
  expect(dialog().getByRole<HTMLButtonElement>("button", { name: "Approve plan" }).disabled).toBe(true);
  expect(dialog().getByText(/Rename the source items/)).toBeTruthy();
  expect(dialog().getByRole<HTMLButtonElement>("button", { name: "Discard plan" }).disabled).toBe(false);
});

// Let the deadlines pass without a click or a refresh. The usual press waits on real timers.
const pressWithClock = (name: string | RegExp) =>
  act(async () => void fireEvent.click(dialog().getByRole("button", { name })));
const advanceTo = (at: number) => act(() => void jest.advanceTimersByTime(at - Date.now()));

test("successive plan and credential deadlines update the overview without fetching the source again", async () => {
  const first = Date.now() + 60_000;
  const second = first + 1_000;
  const fake = configurationLibrary(ADA_ID, {
    status: {
      pending: [{ id: "plan", reviewRequired: true, expiresAt: new Date(first).toISOString() }],
      credential: { scopes: ["read"], expiresAt: new Date(second).toISOString() },
    },
  });
  await open(fake.configuration);
  jest.useFakeTimers();
  try {
    await pressWithClock(/^Product team skills/);
    const reads = fake.calls.length;
    expect(dialog().getByRole("button", { name: /^Review changes/ })).toBeTruthy();
    expect(dialog().queryByText("Expired")).toBeNull();
    await advanceTo(first);
    expect(dialog().getByText("Expired")).toBeTruthy();
    expect(dialog().queryByText(/This credential expired/)).toBeNull();
    await advanceTo(second);
    expect(dialog().getByText(/This credential expired/)).toBeTruthy();
    expect(fake.calls).toHaveLength(reads);
  } finally {
    jest.useRealTimers();
  }
});

test("an approval question closes and the plan cannot be approved once it expires", async () => {
  const end = Date.now() + 60_000;
  const calls = await library({ review: { expiresAt: new Date(end).toISOString() } });
  jest.useFakeTimers();
  try {
    await pressWithClock(/^Review changes/);
    await pressWithClock("Approve plan");
    expect(dialog().getByText(/sha256:/)).toBeTruthy();
    await advanceTo(end);
    expect(dialog().getByText(/This plan expired/)).toBeTruthy();
    expect(dialog().getByRole<HTMLButtonElement>("button", { name: "Approve plan" }).disabled).toBe(true);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});

test("a credential expiring in Settings leaves an unsaved name alone", async () => {
  const end = Date.now() + 60_000;
  const calls = await library({ status: { credential: { scopes: ["read"], expiresAt: new Date(end).toISOString() } } });
  jest.useFakeTimers();
  try {
    await pressWithClock("Settings");
    const name = () => dialog().getByLabelText<HTMLInputElement>("Source name");
    await act(async () => void fireEvent.change(name(), { target: { value: "Revised name" } }));
    const reads = calls.length;
    await advanceTo(end);
    expect(dialog().getByText(/This credential expired/)).toBeTruthy();
    expect(name().value).toBe("Revised name");
    expect(dialog().getByRole<HTMLButtonElement>("button", { name: "Save changes" }).disabled).toBe(false);
    expect(calls).toHaveLength(reads);
  } finally {
    jest.useRealTimers();
  }
});

test("an invalid skill name explains the format, both in review and before a copy is sent", async () => {
  const calls = await library({
    review: { conflicts: [{ kind: "skill", id: "incident-summary", reason: "invalid_skill_name" }] },
  });
  await press(/^Review changes/);
  expect(dialog().getByText("Invalid name")).toBeTruthy();
  expect(dialog().getByText(/64 lowercase letters/)).toBeTruthy();
  await press("Resources");
  await press(/^code-review/);
  await press(/^Make an independent copy/);
  await type("Source name", "Broken name");
  const make = () => dialog().getByRole<HTMLButtonElement>("button", { name: "Make an independent copy" });
  expect(make().disabled).toBe(true);
  expect(dialog().getByText(/64 lowercase letters/)).toBeTruthy();
  await type("Source name", "valid-copy");
  expect(make().disabled).toBe(false);
  expect(calls.every((c) => c.method === "GET")).toBe(true);
});

test("synced resources read as no access until someone gives it, and a draft claims nothing more", async () => {
  const calls = await library({ noAccess: true });
  await press(/^Choose who can use these resources/);
  expect(dialog().getByText(/Syncing gives no access/)).toBeTruthy();
  await press(/^Ada/);
  const row = (name: string) => dialog().getByRole("button", { name: new RegExp(`^${name}`) }).textContent;
  expect(dialog().getByText(/cannot use anything from this source yet/)).toBeTruthy();
  for (const name of ["code-review", "house-style", "issue-tracker"]) expect(row(name)).toContain("No access");
  // Its type turned on: the skills would be allowed, the rest stay closed, and nothing says it works yet.
  await click(dialog().getByRole("checkbox", { name: "Skills" }));
  expect(row("code-review")).toContain("AllowNot saved");
  expect(row("code-review")).not.toContain("Available");
  expect(row("house-style")).toContain("No access");
  expect(row("issue-tracker")).toContain("No access");
  expect(dialog().queryByText(/cannot use anything/)).toBeNull();
  await click(dialog().getByRole("checkbox", { name: "Skills" }));
  expect(row("code-review")).toContain("No access");
  expect(dialog().getByRole<HTMLButtonElement>("button", { name: "Save changes" }).disabled).toBe(true);
  await click(dialog().getByRole("checkbox", { name: "Skills" }));
  await press("Save changes");
  expect(calls.find((c) => c.method === "PUT")?.body).toEqual({
    baseRevision: 4,
    preferences: { inherit: ["skill"], overrides: {} },
  });
  expect(row("code-review")).toContain("AllowAvailable");
});

test("turning a type off and on keeps what was set for one resource", async () => {
  const calls = await library();
  await press("Agents");
  await press(/^Ada/);
  const row = (name: string) => dialog().getByRole("button", { name: new RegExp(`^${name}`) }).textContent;
  await click(dialog().getByRole("checkbox", { name: "Instructions" }));
  expect(row("house-style")).toContain("No access");
  expect(row("issue-tracker")).toContain("Ask first");
  await click(dialog().getByRole("checkbox", { name: "Skills" }));
  expect(row("code-review")).toContain("No access");
  await press("Save changes");
  const saved = calls.find((c) => c.method === "PUT")?.body;
  expect(saved).toMatchObject({ preferences: { inherit: ["instructions"] } });
  const { overrides } = (saved as { preferences: { overrides: Record<string, { mode: string }> } }).preferences;
  expect(Object.values(overrides).map((o) => o.mode)).toEqual(["ask", "disabled"]);
});

test("a large library can be narrowed to the remaining resources without access, including unsaved choices", async () => {
  const calls = await library({ resources: MANY_RESOURCES, noAccess: true });
  await press("Agents");
  await press(/^Ada/);
  expect(dialog().getByText("Resources · 75")).toBeTruthy();
  await press("Load more");
  expect(dialog().getByText("task-60")).toBeTruthy();
  await click(dialog().getByRole("checkbox", { name: "Skills" }));
  await click(dialog().getByRole("combobox", { name: "Access" }));
  expect(screen().getByRole("option", { name: "Not saved · 70" })).toBeTruthy();
  await click(screen().getByRole("option", { name: "No access · 5" }));
  expect(dialog().getByText("notes-75")).toBeTruthy();
  expect(dialog().queryByText("task-1")).toBeNull();
  await type("Search by name or ID", "task-1");
  await press("Clear filters");
  expect(dialog().getByText("task-1")).toBeTruthy();
  expect(calls.every((c) => c.method === "GET")).toBe(true);
});

test("an external agent needs permission for each item and cannot be given an MCP server", async () => {
  const calls = await library();
  await press("Agents");
  await press(/^Desk assistant/);
  expect(dialog().queryByRole("checkbox", { name: "Skills" })).toBeNull();
  await press(/^issue-tracker/);
  expect(dialog().queryByRole("button", { name: "Save changes" })).toBeNull();
  await press("Back");
  await press(/^code-review/);
  await click(dialog().getByRole("radio", { name: "Allow" }));
  expect(dialog().getByRole<HTMLButtonElement>("button", { name: "Save changes" }).disabled).toBe(true);
  await click(dialog().getByRole("checkbox", { name: /Allow this external provider/ }));
  await press("Save changes");
  const skill = RESOURCES.find((r) => r.name === "code-review");
  if (!skill) throw new Error("Missing sample skill");
  expect(calls.filter((c) => c.method === "PUT").map((c) => c.body)).toEqual([
    {
      baseRevision: 4,
      preferences: { inherit: [], overrides: { [skill.resourceId]: { mode: "allow", external: true } } },
    },
  ]);
});

test("an expired publisher is directed to replace the credential before the first sync", async () => {
  await library({
    status: { pending: [], lastSyncAt: null, credential: { scopes: ["read"], expiresAt: "2024-01-01T00:00:00Z" } },
  });
  expect(dialog().queryByText(/credential is ready/)).toBeNull();
  await press("Replace credential");
  expect(dialog().getByRole("checkbox", { name: "Read status and inventory" }).getAttribute("aria-checked")).toBe(
    "true",
  );
});
