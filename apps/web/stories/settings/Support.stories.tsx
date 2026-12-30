import type { ApiClient } from "@agenteschat/client";
import { supportText } from "@agenteschat/client/lib/support-words";
import { resolveLocale } from "@agenteschat/i18n/locale";
import { managedRights, operatorRights } from "@agenteschat/ui/support-access";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, waitFor, within } from "storybook/test";
import { caseId, inboxId, sampleSupport } from "../../test/fakes/support";
import { ORG_ID, screen } from "../app";

const meta = {
  title: "Web/Support/Inbox",
  parameters: {
    covers: {
      route: "/org/$orgId/support",
      desktop: ["components/support/Panels.tsx#Panel"],
      files: [
        "components/support/common.tsx",
        "components/support/Navigation.tsx",
        "components/support/Room.tsx",
        "components/support/Assistant.tsx",
        "components/support/Details.tsx",
        "components/support/ProfileActivity.tsx",
        "components/support/Panels.tsx",
        "components/support/ShortcutSettings.tsx",
        "components/support/Service.tsx",
        "components/support/Dashboard.tsx",
        "components/support/Recipients.tsx",
        "components/support/Review.tsx",
        "components/support/Managed.tsx",
        "components/support/Writing.tsx",
        "components/support/HistoryTools.tsx",
        "components/support/Queue.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;
const desk = "/org/" + ORG_ID + "/support";
function teamInbox(api: ApiClient) {
  const overview = api.orgs.overview;
  api.orgs.overview = async (...args) => ({ ...(await overview(...args)), support: true });
  const fake = sampleSupport(api);
  const reference = fake.rows[0];
  if (!reference) throw Error("Missing conversation");
  const now = Math.floor(Date.now() / 1000) - 60;
  fake.account.lastSuccess = new Date(now * 1000).toISOString();
  Object.assign(fake.contact, { name: "Lea Santos", email: "lea@example.org", external: "student-312" });
  const cases = [
    ["Lea Santos", "Certificate after my final exam", "Thanks, I found it. Can I download a PDF too?"],
    ["Kai Martin", "Missing course receipt", "I checked my email, including spam."],
    ["Elena Cruz", "Audio in lesson 3", "I can hear the examples now, thanks!"],
    ["Maya Roy", "Changing my study plan", "Is there a way to practice in the evening?"],
    ["Noah Greene", "Reset my progress", "I would like to try the first unit again."],
    ["Jamie Flores", "Password reset", "I still haven't received the link."],
    ["Maria Evans", "Access on another device", "Do I need a new account for my tablet?"],
    ["Iris Lee", "New vocabulary", "How can I save my favorite words?"],
  ] as const;
  fake.rows.splice(
    0,
    fake.rows.length,
    ...cases.map(([customer, title, preview], index) => ({
      ...reference,
      externalId: index ? String(330 + index) : caseId,
      customer,
      title,
      preview,
      created: now - 4200 - index * 462,
      updated: now - index * 462,
      unread: index === 1 || index === 3 || index === 6,
      admin: index % 2 ? null : "6",
      favorite: index === 3,
      attachments: index === 2,
      priority: index === 1 ? "urgent" : "none",
      waiting: index === 2 ? null : now - 150,
      channel: index % 3 === 1 ? "email" : "chat",
    })),
  );
  const messages = [
    ["user", "Hi! I passed my final exam this morning. Where can I find my certificate?"],
    ["admin", "Congratulations, Lea! Open your profile and choose Certificates under Achievements."],
    ["note", "The course is complete. Confirm the certificate number before requesting a new copy."],
    ["user", cases[0][2]],
  ] as const;
  fake.parts.push(
    ...messages.map(([role, body], index) => ({
      id: "p" + index,
      at: now - (3 - index) * 240,
      changed: null,
      redacted: false,
      type: role === "note" ? "note" : "comment",
      role: role === "user" ? "user" : "admin",
      authorId: role === "user" ? "99" : "6",
      author: role === "user" ? "Lea Santos" : "Mira",
      body,
      ai: false,
      translations: {},
      attachments: [],
    })),
  );
  return fake;
}
const state = { authConfig: { workspaceApps: true } };
export const Inbox: StoryObj = screen(desk, {
  state,
  prepare: teamInbox,
  async play({ canvasElement }) {
    await waitFor(() => {
      const edge = (unread: boolean) =>
        canvasElement.querySelector(`.sd-case[data-unread="${unread}"] time`)?.getBoundingClientRect().right;
      const read = edge(false);
      const unread = edge(true);
      if (!read || !unread || Math.abs(read - unread) > 1) throw Error("Unread dots must not shift timestamps");
      const pick = canvasElement.querySelector(".sd-pick-check")?.getBoundingClientRect();
      const face = canvasElement.querySelector(".sd-face")?.getBoundingClientRect();
      if (!pick || !face || Math.abs(pick.left + pick.right - face.left - face.right) > 2)
        throw Error("The selection control must line up with the avatar");
      if (matchMedia("(hover: hover)").matches ? Math.abs(pick.y - face.y) > 1 : pick.top < face.bottom)
        throw Error("The control must replace the avatar on hover or sit below it on touch screens");
    });
  },
});
export const MoreConversations: StoryObj = screen(desk, {
  state,
  prepare(api) {
    const f = teamInbox(api);
    f.paging.size = 4;
  },
  async play({ canvasElement, globals }) {
    const l = supportText(resolveLocale(globals.locale ?? "en"));
    const more = await within(canvasElement).findByRole("button", { name: l("more") });
    await waitFor(() => {
      const box = more.getBoundingClientRect();
      const list = more.closest(".sd-cases")?.getBoundingClientRect();
      if (!list || !box.width || Math.abs(box.left + box.width / 2 - list.left - list.width / 2) > 2)
        throw Error("Pagination must stay centered within the case list");
    });
  },
});
export const Table: StoryObj = screen(desk, {
  state,
  prepare: teamInbox,
  async play({ canvasElement, globals }) {
    const canvas = within(canvasElement);
    const l = supportText(resolveLocale(globals.locale ?? "en"));
    await userEvent.click(await canvas.findByRole("radio", { name: l("tableView") }));
    const table = await canvas.findByRole("table", { name: l("queue") });
    // A direct button click misses overlapping row targets. Check where a pointer on the subject would land.
    await waitFor(() => {
      const rows = table.querySelectorAll<HTMLTableRowElement>("tbody tr:nth-child(-n+2)");
      if (rows.length < 2) throw Error("Expected at least two conversations");
      for (const row of rows) {
        const open = within(row).getByRole("button");
        const subject = row.cells.item(1);
        if (!subject) throw Error("Expected a conversation subject");
        const { left, top, width, height } = subject.getBoundingClientRect();
        const hit = table.ownerDocument.elementFromPoint(left + width / 2, top + height / 2);
        if (!open.contains(hit)) throw Error("The subject must open its own conversation");
      }
    });
  },
});
export const Search: StoryObj = screen(desk, {
  state,
  prepare: teamInbox,
  async play({ canvasElement, globals }) {
    const canvas = within(canvasElement);
    const l = supportText(resolveLocale(globals.locale ?? "en"));
    await userEvent.click(await canvas.findByRole("button", { name: l("search"), expanded: false }));
    await canvas.findByRole("searchbox");
  },
});
function openQueueMenu(menu: "state" | "order"): NonNullable<StoryObj["play"]> {
  return async ({ canvasElement, globals }) => {
    const l = supportText(resolveLocale(globals.locale ?? "en"));
    const trigger = await within(canvasElement).findByRole("button", {
      name: (value) => value.startsWith(l(menu) + " · "),
    });
    await userEvent.click(trigger);
    await within(document.body).findAllByRole("menuitemradio");
  };
}
export const StatusFilter: StoryObj = screen(desk, { state, prepare: teamInbox, play: openQueueMenu("state") });
export const Filters: StoryObj = screen(desk, {
  state,
  prepare: teamInbox,
  async play({ canvasElement, globals }) {
    const l = supportText(resolveLocale(globals.locale ?? "en"));
    await userEvent.click(await within(canvasElement).findByRole("button", { name: l("filters") }));
    const dialog = await within(document.body).findByRole("dialog", { name: l("filters") });
    await within(dialog).findByRole("combobox", { name: l("filterField") });
  },
});
export const ConversationOrder: StoryObj = screen(desk, { state, prepare: teamInbox, play: openQueueMenu("order") });

function manage(
  action: "editSidebar" | "changeShortcuts" | "help" | "manageSidebar" | "saveView",
): NonNullable<StoryObj["play"]> {
  return async ({ canvasElement, globals }) => {
    const page = within(document.body);
    const l = supportText(resolveLocale(globals.locale ?? "en"));
    const title = await waitFor(() => {
      const toggle = canvasElement.querySelector<HTMLButtonElement>(".sd-queue-title");
      if (!toggle) throw Error("Missing inbox switcher");
      return toggle;
    });
    if (!canvasElement.querySelector(".sd-nav")?.getClientRects().length) await userEvent.click(title);
    await userEvent.click(await page.findByRole("button", { name: l("manageSidebar") }));
    if (action === "manageSidebar") {
      await page.findByRole("menuitem", { name: l("editSidebar") });
      return;
    }
    await userEvent.click(await page.findByRole("menuitem", { name: l(action) }));
    await page.findByRole("dialog", { name: l(action) });
  };
}
export const ManageSidebar: StoryObj = screen(desk, { state, prepare: teamInbox, play: manage("manageSidebar") });
export const SaveView: StoryObj = screen(desk, { state, prepare: teamInbox, play: manage("saveView") });
export const Shortcuts: StoryObj = screen(desk, { state, prepare: teamInbox, play: manage("help") });
export const ChangeShortcuts: StoryObj = screen(desk, { state, prepare: teamInbox, play: manage("changeShortcuts") });
export const Sidebar: StoryObj = screen(desk, {
  state,
  prepare(api) {
    const fake = teamInbox(api);
    fake.account.shared = true;
    fake.account.sharedAdminId = "6";
    if (fake.account.policy) fake.account.policy.providerAdminId = null;
    fake.preferences.push({
      owner: "teammate",
      key: "synthetic",
      kind: "view",
      shared: true,
      data: {
        name: "Billing",
        favorite: true,
        filters: { view: "all", state: "open", ascending: false, sort: "start", channel: "email" },
      },
    });
  },
  play: manage("editSidebar"),
});
const selected = desk + "?account=" + inboxId + "&case=" + caseId;
function caseContext(api: ApiClient, html?: string) {
  const fake = teamInbox(api);
  const first = fake.parts[0];
  if (!first) throw Error("Missing first message");
  const bot = { ...first, role: "bot", author: "Nova", authorId: "9", ai: true, body: "" };
  fake.parts.splice(
    1,
    0,
    { ...bot, id: "assigned", type: "default_assignment" },
    { ...bot, id: "language", type: "language_detection_details" },
    {
      ...bot,
      id: "welcome",
      type: "sent",
      body: "I have your message. A member of our team will be with you shortly.",
    },
    {
      ...bot,
      id: "status",
      type: "ticket_state_updated_by_admin",
      change: { kind: "ticketStatus", before: "submitted", after: "in_progress" },
    },
    {
      ...bot,
      id: "subject",
      type: "conversation_attribute_updated_by_admin",
      change: { kind: "field", field: "Issue type", before: "Enrollment", after: "Certificate request" },
    },
    {
      ...bot,
      id: "tags",
      type: "conversation_tags_updated",
      change: { kind: "tags", added: ["Certificate", "Courses"], removed: ["General"] },
    },
  );
  const updatedAt = new Date().toISOString();
  fake.related.push(
    {
      kind: "ticket",
      externalId: "ticket:157",
      title: "Certificate request",
      updatedAt,
      state: "submitted",
      version: 1,
      linked: true,
      contact: true,
    },
    {
      kind: "conversation",
      externalId: "300",
      title: "Missing receipt for my course renewal and a copy of my payment history",
      updatedAt,
      state: "open",
      version: 1,
      contact: true,
    },
    { kind: "conversation", externalId: "301", title: "301", updatedAt, state: "closed", version: 1, contact: true },
  );
  fake.panel(async () => ({
    entry: "receipt_summary",
    input: {},
    html,
    result: {
      content: "",
      data: {
        student: "Lea Santos",
        verified: updatedAt,
        licenses: "Illustration",
        access: "Drawing from life · Active",
        payments: "Drawing from life · Paid",
        certificates: "Introductory drawing",
        progress: "Week 8 · Complete",
      },
    },
  }));
  const panel = fake.panels[0];
  if (panel) {
    panel.name = "Ficha del estudiante";
    panel.tools.push({
      name: "request_copy",
      mode: "review",
      fields: [],
      label: "Request a new certificate",
      appOnly: true,
    });
  }
}
export const ChangeDetails: StoryObj = screen(selected, {
  state,
  prepare: caseContext,
  async play({ canvasElement, globals }) {
    const page = within(canvasElement);
    const l = supportText(resolveLocale(globals.locale ?? "en"));
    await userEvent.click(await page.findByText(l("providerActivity") + " · 3"));
    await userEvent.click(await page.findByText("Issue type"));
    await page.findByText(l("changeBefore"));
  },
});
export const ProfileNotes: StoryObj = screen(selected, {
  state,
  prepare(api) {
    const { account } = teamInbox(api);
    if (!account.policy) throw Error("No policy");
    account.policy.deskRole = "supervisor";
    account.policy.rights = [...operatorRights, "mergeContacts", "writeProfileNotes", "deleteProfileNotes"];
    account.includeContacts = true;
    account.dataFields = ["notes", "companies", "email"];
  },
  async play({ canvasElement, globals }) {
    const page = within(canvasElement);
    const l = supportText(resolveLocale(globals.locale ?? "en"));
    await page.findByText("Hi! I passed my final exam this morning. Where can I find my certificate?");
    if (!canvasElement.querySelector(".sd-side")?.getClientRects().length)
      await userEvent.click(await page.findByRole("button", { name: l("details") }));
    await userEvent.click(await page.findByText(l("profileTimeline")));
    await page.findByText("Call in the afternoon");
  },
});
export const CaseContext: StoryObj = screen(selected, {
  state,
  prepare: caseContext,
  async play({ canvasElement, globals }) {
    const l = supportText(resolveLocale(globals.locale ?? "en"));
    const page = within(canvasElement);
    await page.findByText("I have your message. A member of our team will be with you shortly.");
    if (!canvasElement.querySelector(".sd-side")?.getClientRects().length) {
      await userEvent.click(await page.findByRole("button", { name: l("details") }));
    }
    await userEvent.click(await page.findByText(l("related")));
    await page.findByRole("region", { name: l("linkedCases") });
    await page.findByText("Drawing from life · Paid");
  },
});
/** The desktop window renders the projected values and host actions even if the service returns HTML. */
export const DesktopPanel: StoryObj = screen(selected, {
  state,
  desktop: {},
  prepare: (api) => caseContext(api, "<p>Service view</p>"),
  async play({ canvasElement, globals }) {
    const page = within(canvasElement);
    const l = supportText(resolveLocale(globals.locale ?? "en"));
    await page.findByText("I have your message. A member of our team will be with you shortly.");
    if (!canvasElement.querySelector(".sd-side")?.getClientRects().length) {
      await userEvent.click(await page.findByRole("button", { name: l("details") }));
    }
    await page.findByText("Drawing from life · Paid");
    await page.findByRole("button", { name: "Request a new certificate" });
    if (page.queryByTitle(l("studentProfile"))) throw Error("The desktop app must use native panel controls");
    page.getByText(l("studentProfile")).scrollIntoView({ block: "start" });
  },
});
export const Conversation: StoryObj = screen(selected, {
  state,
  prepare: teamInbox,
  async play({ canvasElement }) {
    await waitFor(() => {
      const avatar = canvasElement.querySelector(".sd-message-author [data-kind=person]");
      const face = avatar?.getBoundingClientRect();
      const initials = avatar?.firstElementChild?.getBoundingClientRect();
      if (!face?.width || !initials || Math.abs(face.left + face.right - initials.left - initials.right) > 2)
        throw Error("The author's initials must be centered in the avatar");
      const message = canvasElement.querySelector('.sd-message[data-kind="note"]');
      const note = message?.getBoundingClientRect();
      const translation = message?.querySelector(".sd-translate")?.getBoundingClientRect();
      const author = message?.querySelector(".sd-message-author")?.getBoundingClientRect();
      if (
        !translation ||
        !author ||
        translation.left < author.right ||
        translation.top >= author.bottom ||
        translation.bottom <= author.top
      )
        throw Error("The translation action must sit beside the note author without covering the timestamp");
      const composer = canvasElement.querySelector(".sd-composer")?.getBoundingClientRect();
      if (!note || !composer || Math.abs(note.left - composer.left) > 1)
        throw Error("The internal note and composer must share a gutter");
    });
  },
});
export const DetailsLayout: StoryObj = screen(selected, {
  state,
  prepare: teamInbox,
  async play({ canvasElement, globals }) {
    const l = supportText(resolveLocale(globals.locale ?? "en"));
    const page = within(canvasElement);
    await waitFor(() => {
      if (!canvasElement.querySelector(".sd-open-details")) throw Error("Missing details control");
    });
    if (!canvasElement.querySelector(".sd-side")?.getClientRects().length) {
      await userEvent.click(await page.findByRole("button", { name: l("details") }));
    }
    await userEvent.click(await page.findByRole("button", { name: l("layout") }));
    await page.findByRole("checkbox", { name: l("conversationAttributes") });
  },
});
export const ConversationOptions: StoryObj = screen(selected, {
  state,
  prepare: teamInbox,
  async play({ canvasElement, globals }) {
    const l = supportText(resolveLocale(globals.locale ?? "en"));
    const page = within(document.body);
    await userEvent.click(await within(canvasElement).findByRole("button", { name: l("actions") }));
    await page.findByRole("menuitemcheckbox", { name: l("showEvents") });
  },
});
function caseDialog(action: "snooze" | "actions" | "escalate" | "articles" | "macros"): StoryObj {
  return screen(selected, {
    state,
    prepare: teamInbox,
    async play({ canvasElement, globals }) {
      const l = supportText(resolveLocale(globals.locale ?? "en"));
      const page = within(document.body);
      const direct = action === "snooze" || action === "macros";
      await userEvent.click(await within(canvasElement).findByRole("button", { name: l(direct ? action : "actions") }));
      if (!direct) await userEvent.click(await page.findByRole("menuitem", { name: l(action) }));
      await page.findByRole("dialog", { name: l(action === "snooze" ? "actions" : action) });
    },
  });
}
export const ConversationActions = caseDialog("actions");
function supervisorStory(view: "actions" | "company" | "review"): StoryObj {
  return screen(selected, {
    state,
    prepare(api) {
      const { account } = teamInbox(api);
      if (!account.policy) throw Error("No policy");
      account.policy.deskRole = "supervisor";
      account.policy.rights = [...operatorRights, ...managedRights];
      account.includeTickets = account.includeContacts = true;
      account.dataFields = ["companies", "email", "notes"];
    },
    async play({ canvasElement, globals }) {
      const l = supportText(resolveLocale(globals.locale ?? "en"));
      const page = within(document.body);
      await userEvent.click(await within(canvasElement).findByRole("button", { name: l("actions") }));
      await userEvent.click(await page.findByRole("menuitem", { name: l("actions") }));
      await userEvent.click(await page.findByRole("button", { name: l("supervisorTools") }));
      await page.findByRole("dialog", { name: l("supervisorTools") });
      if (view === "company") {
        await userEvent.click(await page.findByRole("button", { name: l("companyCreate") }));
        await page.findByLabelText(l("companyRef"));
      }
      if (view === "review") {
        await userEvent.click(await page.findByRole("button", { name: l("contactBlock") }));
        await userEvent.click(await page.findByRole("button", { name: l("review") }));
        await page.findByText(l("managedCheck"));
      }
    },
  });
}
export const SupervisorTools = supervisorStory("actions");
export const NewCompany = supervisorStory("company");
export const ImpactReview = supervisorStory("review");
export const Escalate = caseDialog("escalate");
export const Snooze = caseDialog("snooze");
export const HelpArticles = caseDialog("articles");
export const Macros = caseDialog("macros");

export const ReadOnly: StoryObj = screen(selected, {
  state,
  prepare(api) {
    const { account } = teamInbox(api);
    account.canWrite = false;
    account.shared = true;
    if (account.policy) account.policy.grants = ["read", "chat", "contacts"];
  },
});
export const Access: StoryObj = screen(desk + "?settings=1", { prepare: sampleSupport });
function setting(tab: "interfaces" | "health"): StoryObj {
  return {
    ...Access,
    async play({ globals }) {
      const l = supportText(resolveLocale(globals.locale ?? "en"));
      const page = within(document.body);
      await userEvent.click(await page.findByRole("button", { name: l(tab) }));
      await page.findByRole("button", { name: l(tab), pressed: true });
    },
  };
}
export const PanelsAndTools = setting("interfaces");
export const Health = setting("health");

export const SensitiveAccess: StoryObj = screen(desk + "?settings=1", {
  prepare(api) {
    const { account } = sampleSupport(api);
    if (!account.policy) throw Error("No policy");
    account.policy.deskRole = "supervisor";
    account.policy.rights = ["teamReports", "tagCases"];
  },
  async play({ globals }) {
    const l = supportText(resolveLocale(globals.locale ?? "en"));
    const page = within(document.body);
    await userEvent.click(await page.findByRole("button", { name: l("access") }));
    const section = await page.findByText((v) => v.startsWith(l("managedPermissions") + " · "));
    await userEvent.click(section);
    const hint = await page.findByText(l("managedPermissionsHint"));
    hint.scrollIntoView({ block: "start" });
  },
});
export const ReviewAccess: StoryObj = {
  ...Access,
  play: async () => {
    const page = within(document.body);
    const press = async (name: string) => userEvent.click(await page.findByRole("button", { name }, { timeout: 5000 }));
    await press("Access");
    const permissions = document.querySelectorAll(".sd-list label");
    if (!permissions.length) throw Error("Missing permission labels");
    for (const label of permissions) {
      const box = label.getBoundingClientRect();
      const control = label.closest(".sd-check")?.querySelector('[role="checkbox"]')?.getBoundingClientRect();
      if (!control || control.top >= box.bottom || control.bottom <= box.top)
        throw Error("Every permission must keep its checkbox on the same row");
    }
    await press("Preview");
    await page.findByRole("dialog", {}, { timeout: 5000 });
  },
};

export const MissedDeadline: StoryObj = screen(selected, {
  state,
  prepare(api) {
    const f = teamInbox(api);
    const current = f.rows[0];
    if (!current) throw Error("Missing case");
    current.sla = "missed";
    current.slaDueAt = new Date(Date.now() - 7 * 60000).toISOString();
    current.waiting = Math.floor(Date.now() / 1000) - 27 * 60;
    for (let n = 1; n <= 25; n++) {
      const msg = f.parts[n % 4];
      if (msg)
        f.parts.unshift({
          ...msg,
          id: "earlier" + n,
          at: current.created - 300 * n,
          body: "Could you check the certificate for this course? I finished both parts of the exam.",
        });
    }
  },
});
export const PanelUnavailable: StoryObj = screen(selected, {
  state,
  prepare(api) {
    const f = teamInbox(api);
    f.panel(async () => {
      throw Error("Unavailable");
    });
  },
});
export const AmbiguousContact: StoryObj = screen(selected, {
  state,
  prepare(api) {
    const f = teamInbox(api);
    f.contacts.push("55");
    f.panel(async () => {
      throw Error("No contact should be queried");
    });
    const p = f.panels[0];
    if (!p?.tools[0]) throw Error();
    p.name = "Ficha del estudiante";
    p.tools[0].fields = ["email", "external"];
  },
});
function dashboardStory(view: "summary" | "analytics" | "live"): StoryObj {
  return screen(desk, {
    state,
    prepare(api) {
      teamInbox(api).enableReports();
    },
    async play({ canvasElement, globals }) {
      const l = supportText(resolveLocale(globals.locale ?? "en"));
      const page = within(document.body);
      const trigger = await waitFor(() => {
        const el = canvasElement.querySelector<HTMLButtonElement>(".sd-queue-title");
        if (!el) throw Error("Missing inbox switcher");
        return el;
      });
      if (!canvasElement.querySelector(".sd-nav")?.getClientRects().length) await userEvent.click(trigger);
      await userEvent.click(await page.findByRole("button", { name: l("dashboard") }));
      await page.findByRole("table", { name: l("members") });
      if (view === "analytics") {
        await userEvent.click(await page.findByText(l("deskAnalysis")));
        await page.findByRole("region", { name: l("deskAnalysis") });
      }
      if (view === "live") {
        await userEvent.click(await page.findByText(l("deskMonitor")));
        await page.findByRole("table", { name: l("deskMonitor") });
      }
    },
  });
}
export const Dashboard = dashboardStory("summary");
export const Breakdown = dashboardStory("analytics");
export const TeamSnapshot = dashboardStory("live");
export const ActivePeriods: StoryObj = screen(selected, {
  state,
  prepare(api) {
    teamInbox(api).enableReports();
  },
  async play({ canvasElement, globals }) {
    const l = supportText(resolveLocale(globals.locale ?? "en"));
    const page = within(document.body);
    if (!canvasElement.querySelector(".sd-side")?.getClientRects().length)
      await userEvent.click(await page.findByRole("button", { name: l("details") }));
    await userEvent.click(await page.findByRole("button", { name: l("activeIntervals") }));
    await page.findByText(l("intervalOpen"));
  },
});

function routedInbox(api: ApiClient) {
  const f = teamInbox(api);
  f.enableRouting();
  if (!f.account.policy) throw Error("No policy");
  f.account.policy.rights = [...operatorRights];
  f.account.dataFields = ["email"];
  f.account.historyDays = 90;
  const item = f.rows[0];
  if (item) item.ownerId = "u-walter";
}
export const Owned: StoryObj = screen(selected, { state, prepare: routedInbox });
export const HistoryFilters: StoryObj = screen(desk, {
  state,
  prepare: routedInbox,
  async play({ canvasElement, globals }) {
    const l = supportText(resolveLocale(globals.locale ?? "en"));
    const page = within(canvasElement);
    await userEvent.click(await page.findByRole("button", { name: l("search") }));
    await userEvent.click(await page.findByRole("button", { name: (name) => name.startsWith(l("olderHistory")) }));
    const d = within(await within(document.body).findByRole("dialog", { name: l("olderHistory") }));
    await userEvent.click(await d.findByRole("button", { name: l("filters") }));
    await d.findByLabelText(l("archiveEmail"));
  },
});
export const WritingNote: StoryObj = screen(selected, {
  state,
  prepare: teamInbox,
  async play({ canvasElement, globals }) {
    const l = supportText(resolveLocale(globals.locale ?? "en"));
    const page = within(canvasElement);
    await userEvent.click(await page.findByRole("button", { name: l("note") }));
    const input = await page.findByRole("textbox", { name: l("note") });
    await userEvent.type(input, "Check the receipt");
    await userEvent.click(await page.findByRole("button", { name: l("formatBar") }));
    await userEvent.click(await page.findByRole("button", { name: l("formatBullet") }));
  },
});
export const Availability: StoryObj = screen(desk, {
  state,
  prepare: routedInbox,
  async play({ canvasElement, globals }) {
    const l = supportText(resolveLocale(globals.locale ?? "en"));
    const page = within(document.body);
    const trigger = await waitFor(() => {
      const t = canvasElement.querySelector<HTMLButtonElement>(".sd-queue-title");
      if (!t) throw Error("Missing inbox switcher");
      return t;
    });
    if (!canvasElement.querySelector(".sd-nav")?.getClientRects().length) await userEvent.click(trigger);
    const link = await page.findByRole("button", { name: (s) => s.startsWith(l("myAvailability") + " · ") });
    await userEvent.click(link);
    await page.findByRole("dialog", { name: l("myAvailability") });
  },
});
export const NewConversation: StoryObj = screen(desk, {
  state,
  prepare: routedInbox,
  async play({ canvasElement, globals }) {
    const l = supportText(resolveLocale(globals.locale ?? "en"));
    await userEvent.click(await within(canvasElement).findByRole("button", { name: l("newConversation") }));
    const d = within(await within(document.body).findByRole("dialog", { name: l("newConversation") }));
    await userEvent.type(d.getByLabelText(l("findContact")), "Jas");
    await userEvent.click(await d.findByRole("button", { name: /Jas Student/ }));
    await userEvent.type(d.getByLabelText(l("subject")), "Your study plan");
    await userEvent.type(d.getByLabelText(l("messageBody")), "Does the evening session work for you?");
  },
});
export const CloseReview: StoryObj = screen(selected, {
  state,
  prepare: routedInbox,
  async play({ canvasElement, globals }) {
    const l = supportText(resolveLocale(globals.locale ?? "en"));
    await userEvent.click(await within(canvasElement).findByRole("button", { name: l("close") }));
    await within(document.body).findByText(l("nextAfterChange"));
  },
});

function helpStory(
  view: "start" | "answer" | "summary" | "waiting" | "failed" | "translate" | "improve" | "ready",
): StoryObj {
  return screen(selected, {
    state,
    prepare(api) {
      const f = teamInbox(api);
      if (view === "ready")
        f.work.suggestion = {
          name: "Guide",
          at: new Date().toISOString(),
          text: "Hi Lea, you can look for a download button next to your certificate. Please tell us if you don’t see it.",
        };
      f.assistant(async ({ task, language }) => {
        if (view === "failed") throw Error("No answer");
        if (view === "waiting") return new Promise<string>(() => {});
        if (task === "summarize" && language === "es")
          return "Lea encontró su certificado después del examen final. Quiere descargarlo en PDF. Falta confirmar si el curso permite la descarga.";
        if (task === "summarize" && language.startsWith("pt"))
          return "Lea encontrou o certificado após a prova final. Ela quer baixar um PDF. Falta confirmar se o curso oferece essa opção.";
        if (task === "summarize")
          return "Lea found her certificate after the final exam. She wants to download a PDF. Confirm whether the course offers a download.";
        return "Hi Lea, I’m glad you found your certificate! Can you see a download button next to it? If it’s missing, let us know what device you’re using.";
      });
    },
    async play({ canvasElement, globals }) {
      const l = supportText(resolveLocale(globals.locale ?? "en"));
      const page = within(canvasElement);
      const draft = await page.findByRole("textbox", { name: l("reply") });
      if (view === "answer" || view === "improve" || view === "ready")
        await userEvent.type(draft, "Hi Lea, let’s check your certificate.");
      await userEvent.click(await page.findByRole("button", { name: l("aiCompose") }));
      const help = within(await page.findByRole("region", { name: l("aiHelp") }));
      if (view === "start" || view === "ready") {
        if (view === "ready") await help.findByRole("button", { name: new RegExp(l("draftReady")) });
        await help.findByRole("button", { name: l("aiSummarize") });
        return;
      }
      if (view === "improve") {
        await userEvent.click(await help.findByRole("button", { name: l("aiImprove") }));
        await help.findByRole("combobox", { name: l("aiHow") });
        return;
      }
      if (view === "translate") {
        await userEvent.click(await help.findByRole("button", { name: l("aiTranslate") }));
        await help.findByRole("textbox", { name: l("aiTranslationText") });
        return;
      }
      await userEvent.click(
        await help.findByRole("button", { name: l(view === "summary" ? "aiSummarize" : "aiDraft") }),
      );
      if (view === "waiting") await help.findByRole("status");
      else if (view === "failed") await help.findByRole("alert");
      else await help.findByText(l(view === "summary" ? "aiPrivateResult" : "aiProposed"));
    },
  });
}
export const AiHelp = helpStory("start");
export const AiHelpWithDraft = helpStory("ready");
export const ImproveDraft = helpStory("improve");
export const AiDraft = helpStory("answer");
export const PrivateSummary = helpStory("summary");
export const TranslateMessage = helpStory("translate");
export const WaitingForHelp = helpStory("waiting");
export const HelpUnavailable = helpStory("failed");
