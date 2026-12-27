import { afterEach, expect, setSystemTime, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

const { act, cleanup, waitFor } = await import("@testing-library/react");
const { environmentManager } = await import("@tanstack/react-query");
const { ADA_ID, createFakeApi, ENG_ID, fakeAppsOf, ORG_ID, seedState } = await import("./fake-api");
const { renderApp, renderPage, screen, settle } = await import("./render");
const { alertsFixture } = await import("./alerts-fixture");
const { PausedChip } = await import("@/components/Machines");

const { PlanMeter } = await import("@agenteschat/ui");
const { AuthorStatus } = await import("@/components/Presence");
const { usePlanText } = await import("@/hooks/usePlanText");

/** What the mark beside an author's name says. */
const statusSaid = () => document.querySelector(".msg-status")?.getAttribute("title") ?? "";
function MeterOf({ usage }: { usage: Parameters<typeof PlanMeter>[0]["usage"] }) {
  return <PlanMeter compact usage={usage} text={usePlanText().text} />;
}

afterEach(() => {
  cleanup();
  setSystemTime();
  Reflect.deleteProperty(document, "hidden");
});

/** The page is left for `ms` and looked at again, with nothing new in it. */
async function away(ms: number) {
  const hide = async (hidden: boolean) => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  };
  await hide(true);
  setSystemTime(new Date(Date.now() + ms));
  await hide(false);
}

test("a file's card says how long ago it changed as time goes by, though nothing else in it does", async () => {
  const api = createFakeApi(seedState());
  const file = await api.artifacts.upload(ORG_ID, new File(["oi"], "ata.txt", { type: "text/plain" }));
  await renderApp(`/org/${ORG_ID}/drive`, { api });
  await settle(6);
  const when = () =>
    screen().getByRole("button", { name: "ata.txt" }).closest(".drive-card")?.querySelector("time")?.textContent;
  await waitFor(() => expect(when()).toBeTruthy());
  const first = when();
  await away(5 * 60_000 + Date.parse(file.updatedAt) - Date.now() + 1000);
  await waitFor(() => expect(when()).toContain("5"));
  expect(when()).not.toBe(first);
});

test("a conversation left open past midnight calls yesterday what was today", async () => {
  // The day of the sample conversation, in the evening.
  setSystemTime(new Date("2026-10-14T21:00:00"));
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
  await settle(6);
  const days = () => [...document.querySelectorAll(".channel__col .ac-divider")].map((d) => d.textContent?.trim());
  expect(days().at(-1)).toBe("Hoje");
  await away(12 * 3600_000);
  await waitFor(() => expect(days().at(-1)).toBe("Ontem"));
});

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

test("a connected app says when it was last used as time goes by", async () => {
  const api = createFakeApi(seedState());
  const at = new Date().toISOString();
  fakeAppsOf.get(api)?.connect({ name: "Claude", connectedAt: at, lastUsedAt: at });
  await renderApp(`/org/${ORG_ID}/settings/apps`, { api });
  await settle(6);
  const facts = () => screen().getByText("Claude", { selector: ".app-row__name" }).closest(".ac-mediarow")?.textContent;
  expect(facts()).toContain("agora");
  await away(5 * MINUTE + 1000);
  await waitFor(() => expect(facts()).toContain("Usado há 5 min"));
});

test("an alert on the board says how long ago it last came as time goes by", async () => {
  const state = seedState();
  const api = createFakeApi(state);
  alertsFixture(api, state);
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(10);
  const when = () => screen().getByText("RDS CPU high").closest("li, .alerts-row, article")?.querySelector("time");
  const first = when()?.textContent;
  expect(first).toBeTruthy();
  await away(3 * DAY);
  await waitFor(() => expect(when()?.textContent).not.toBe(first));
});

test("an invitation left on screen counts down, and past its date it says so and offers to renew it", async () => {
  const state = seedState();
  const api = createFakeApi(state);
  await api.orgs.inviteMany(ORG_ID, { emails: ["ana@example.com"] });
  for (const i of state.invitations) i.expiresAt = new Date(Date.now() + 3 * DAY).toISOString();
  await renderApp(`/org/${ORG_ID}/settings/invites`, { api });
  await settle(6);
  const row = () => screen().getByRole("group", { name: /ana@example\.com/ });
  expect(row().textContent).toContain("3 dias");
  await away(2 * DAY);
  await waitFor(() => expect(row().textContent).toContain("24 h"));
  await away(DAY + MINUTE);
  await waitFor(() => expect(row().dataset.off).toBe("true"));
  expect(row().textContent).toContain("Renovar");
});

test("the Drive's files move from Today to the last days at midnight", async () => {
  setSystemTime(new Date("2026-10-14T21:00:00"));
  const api = createFakeApi(seedState());
  await api.artifacts.upload(ORG_ID, new File(["oi"], "ata.txt", { type: "text/plain" }));
  await renderApp(`/org/${ORG_ID}/drive`, { api });
  await settle(6);
  const group = () => screen().getByRole("button", { name: "ata.txt" }).closest("section")?.textContent;
  await waitFor(() => expect(group()).toContain("Hoje"));
  await away(12 * 60 * MINUTE);
  await waitFor(() => expect(group()).not.toContain("Hoje"));
});

test("a computer's pause is over by itself at its end", async () => {
  await renderPage(<PausedChip paused={{ until: new Date(Date.now() + 10 * MINUTE).toISOString() }} />, {
    api: createFakeApi(seedState()),
  });
  expect(document.querySelector(".machine-chip")?.textContent).toContain("Pausado");
  await away(11 * MINUTE);
  await waitFor(() => expect(document.querySelector(".machine-chip")).toBeNull());
});

test("an agent's minutes at work move on", async () => {
  const since = new Date(Date.now() - 20 * MINUTE).toISOString();
  const line = { by: "auto" as const, text: null, kind: "work" as const, subject: "PR 12", emoji: null, until: null };
  const status = { ...line, since, count: 1 };
  const agentStatuses = [{ agentId: ADA_ID, presence: "busy" as const, status, activeAt: since, work: null }];
  await renderPage(<AuthorStatus actor={{ type: "agent", id: ADA_ID }} />, {
    api: createFakeApi(seedState({ agentStatuses })),
    org: true,
  });
  await settle(6);
  const said = statusSaid;
  expect(said()).toContain("20 min");
  await away(15 * MINUTE);
  await waitFor(() => expect(said()).toContain("35 min"));
});

test("a person's status is gone at its end, though nobody says so", async () => {
  const state = seedState();
  const api = createFakeApi(state);
  const people = api.orgs.people;
  const until = new Date(Date.now() + 1500).toISOString();
  let reads = 0;
  // The server clears a line whose end has passed as the list is read.
  api.orgs.people = async (orgId) => {
    reads++;
    const over = Date.now() >= Date.parse(until);
    return (await people(orgId)).map((p) => ({ ...p, status: over ? null : { text: "Almoço", emoji: null, until } }));
  };
  const me = state.me?.user.id ?? "";
  // Imported before the page is there, the reads take a test for a server, which sets no timer.
  environmentManager.setIsServer(() => false);
  try {
    await renderPage(<AuthorStatus actor={{ type: "person", id: me }} />, { api, org: true });
    await waitFor(() => expect(statusSaid()).toBe("Almoço"));
    const before = reads;
    await waitFor(() => expect(statusSaid()).toBe(""), { timeout: 5000 });
    expect(reads).toBe(before + 1);
  } finally {
    environmentManager.setIsServer(() => true);
  }
}, 10_000);

test("a plan's meter says its limit is over once its window renews", async () => {
  const resetsAt = new Date(Date.now() + 30 * MINUTE).toISOString();
  const usage = { at: new Date().toISOString(), windows: [{ kind: "five_hour" as const, usedPercent: 100, resetsAt }] };
  await renderPage(<MeterOf usage={usage} />, { api: createFakeApi(seedState()) });
  const meter = () => document.querySelector<HTMLElement>(".ac-planmeter");
  expect(meter()?.dataset.state).toBe("limited");
  await away(31 * MINUTE);
  await waitFor(() => expect(meter()?.dataset.state).not.toBe("limited"));
});
