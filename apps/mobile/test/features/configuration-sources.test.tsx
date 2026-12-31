import { expect, setSystemTime, test } from "bun:test";
import { useState } from "react";
import { configurationLibrary, type LibraryLook, MANY_RESOURCES } from "../../../web/test/fakes/configuration-library";
import { ADA_ID, field, phone, press, pressable, show, swipeBack, tell, type, words } from "../render";

const { ConfigurationScreen } = await import("../../src/features/settings/ConfigurationScreen");
const { SkillsScreen } = await import("../../src/features/settings/SkillsScreen");

async function open(look: LibraryLook = {}, agentId?: string) {
  const fake = configurationLibrary(ADA_ID, look);
  let closed = 0;
  await show(<ConfigurationScreen close={() => closed++} scope="personal" agentId={agentId} />, {
    server: (api) => {
      api.configuration = fake.configuration;
    },
  });
  return { calls: fake.calls, closed: () => closed };
}

test("the system's back goes up one page of a source at a time, then leaves the library", async () => {
  const { closed } = await open();
  await press(/^Product team skills/);
  await press("Resources");
  await press(/^code-review/);
  expect(words()).toContain("Look for bugs before style.");
  await swipeBack();
  expect(words()).toContain("house-style");
  await swipeBack();
  expect(words()).toContain("Experiments");
  expect(closed()).toBe(0);
  await swipeBack();
  expect(closed()).toBe(1);
});

test("a name is saved as written, and going back with it unsaved asks first", async () => {
  const { calls } = await open();
  await press(/^Product team skills/);
  await press("Settings");
  await type("Source name", "Product skills");
  await swipeBack();
  await press("Keep editing");
  expect(field("Source name").value).toBe("Product skills");
  await press("Save changes");
  expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ name: "Product skills" });
});

test("a plan is approved by its exact digest only after the system's question", async () => {
  const { calls } = await open();
  await press(/^Product team skills/);
  await press(/^Review changes/);
  await press(/^code-review/);
  expect(words()).toContain("− Look for bugs.");
  expect(words()).toContain("+ Look for bugs and missing tests.");
  await swipeBack();
  await press("Approve plan");
  expect(calls.every((c) => c.method === "GET")).toBe(true);
  await press("Approve plan");
  expect(calls.find((c) => c.method === "POST")?.body).toEqual({
    planId: "plan",
    manifestDigest: `sha256:${"4f".repeat(32)}`,
  });
});

test("confirming an old system question cannot approve a plan that expired in the meantime", async () => {
  const end = Date.now() + 60_000;
  const { calls } = await open({ review: { expiresAt: new Date(end).toISOString() } });
  await press(/^Product team skills/);
  await press(/^Review changes/);
  await press("Approve plan");
  try {
    setSystemTime(end);
    await press("Approve plan");
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(words()).toContain("This plan expired");
  } finally {
    setSystemTime();
  }
});

test("a credential reaches the clipboard, and leaving without it asks", async () => {
  await open();
  await press(/^New publisher/);
  await press("Create credential");
  await press("Create credential");
  expect(words()).toContain("ecs_example-only");
  await press("Done");
  await press("Go back");
  await press("Copy");
  expect(phone.copied).toEqual([{ secret: "ecs_example-only" }]);
  await press("Done");
  expect(words()).not.toContain("ecs_example-only");
});

test("an agent with nothing given says so on its page and on every row", async () => {
  await open({ noAccess: true });
  await press(/^Product team skills/);
  await press("Agents");
  await press(/^Ada/);
  expect(words()).toContain("cannot use anything from this source yet");
  expect(pressable(/^code-review.*No access/)).not.toBeNull();
  await press("Skills");
  expect(pressable(/^code-review.*Allow.*Not saved/)).not.toBeNull();
  expect(pressable(/^house-style.*No access/)).not.toBeNull();
});

test("a library that did not load says so and is read again", async () => {
  let down = true;
  await open({ fails: () => down });
  expect(words()).not.toContain("No sources yet");
  down = false;
  await press("Try again");
  expect(pressable(/^Product team skills/)).not.toBeNull();
});

test("an agent link goes to its own access and remembers the narrowed list on the way back", async () => {
  await open({ noAccess: true, resources: MANY_RESOURCES }, ADA_ID);
  await press(/^Product team skills/);
  expect(words()).toContain("cannot use anything from this source yet");
  await type("Search by name or ID", "notes-75");
  await press(/^notes-75/);
  await swipeBack();
  expect(field("Search by name or ID").value).toBe("notes-75");
  expect(pressable(/^task-1/)).toBeNull();
});

test("an unavailable agent link never silently switches to another agent", async () => {
  const { calls } = await open({}, "not-in-this-library");
  await press(/^Product team skills/);
  expect(words()).toContain("This agent is unavailable here");
  expect(pressable(/^Ada/)).toBeNull();
  expect(calls.every((c) => c.segments.length < 3 && c.method === "GET")).toBe(true);
  await press("See other agents");
  expect(pressable(/^Ada/)).toBeTruthy();
});

test("a second agent link on the same screen respects a draft and changes the active agent only after confirmation", async () => {
  const fake = configurationLibrary(ADA_ID, { noAccess: true });
  let link: (value: string) => void = () => {};
  function Route() {
    const [target, navigate] = useState<string>();
    link = navigate;
    return <SkillsScreen configurationAgent={target} />;
  }
  await show(<Route />, {
    server: (api) => {
      api.configuration = fake.configuration;
    },
  });
  await tell(() => link(ADA_ID));
  await press(/^Product team skills/);
  await press("Skills");
  await tell(() => link("missing-agent"));
  await press("Keep editing");
  expect(pressable(/^code-review.*Not saved/)).not.toBeNull();
  const external = "00000000-0000-4000-8000-000000000900";
  await tell(() => link(external));
  await press("Discard changes");
  expect(words()).toContain("External clients");
  expect(pressable("Skills")).toBeNull();
  expect(fake.calls.at(-1)?.segments.at(-1)).toBe(external);
  expect(fake.calls.every((c) => c.method === "GET")).toBe(true);
});
