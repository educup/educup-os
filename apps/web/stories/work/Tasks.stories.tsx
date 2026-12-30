import type { Message } from "@agenteschat/client";
import { ISSUES_VIEW_DEFAULT } from "@agenteschat/client/lib/issues-view";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { ADA_ID, ATLAS_ID, NOW, ORG_ID, screen, storyI18n } from "../app";
import { onPage } from "../plays";

const meta = {
  title: "Web/Work/Tasks",
  parameters: {
    covers: {
      route: "/org/$orgId/issues/",
      files: [
        "pages/IssuesPage.tsx",
        "pages/IssueBoard.tsx",
        "pages/IssueBulk.tsx",
        "pages/IssuesToolbar.tsx",
        "pages/NewIssueDialog.tsx",
        "pages/IssueProjects.tsx",
        "pages/IssueSlice.tsx",
        "pages/IssueSprints.tsx",
        "pages/IssueViewTabs.tsx",
        "pages/ProjectGitHub.tsx",
        "pages/TaskAgents.tsx",
        "pages/TaskColors.tsx",
        "components/ViewOptions.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const path = `/org/${ORG_ID}/issues`;
const page = () => within(document.body);

/** The board by stage, as a person who never changed the view sees it. */
export const Board: StoryObj = screen(path);

export const List: StoryObj = screen(path, {
  state: { issuesView: { ...ISSUES_VIEW_DEFAULT, layout: "list" } },
});

export const GroupedByPriority: StoryObj = screen(path, {
  state: { issuesView: { ...ISSUES_VIEW_DEFAULT, layout: "list", group: "priority", showCanceled: true } },
});

/** Named views (ADR 0333) over the tasks: more than fit, a private one, and the open one with unsaved changes. */
const namedView = (n: number, name: string, over: object = {}) => {
  const view = { ...ISSUES_VIEW_DEFAULT, layout: "list" as const };
  const id = `0198a000-0000-7000-8000-${String(n).padStart(12, "0")}`;
  return { id, projectId: null, name, private: false, view, mine: view, open: false, last: false, ...over };
};
const issueViews = [
  namedView(1, "Triage"),
  namedView(2, "This sprint, by person", {
    last: true,
    mine: { ...ISSUES_VIEW_DEFAULT, layout: "list", sort: "due" },
  }),
  namedView(3, "Only mine", { private: true }),
  namedView(4, "Everything that waits on a reply from a client"),
  namedView(5, "Finished last week"),
];
const openViewMenu = async () => {
  const trigger = await page().findByRole("button", { name: /^Options for This sprint/ }, { timeout: 5000 });
  await userEvent.click(trigger);
  await expect(await page().findByRole("menu", {}, { timeout: 5000 })).toBeVisible();
};

export const NamedViews: StoryObj = screen(path, { state: { issueViews } });

/** The person's own view, renamed and moved, with a change to save or discard: its menu has no Delete. */
export const OwnViewMenuOpen: StoryObj = screen(path, {
  state: {
    issueViews: issueViews.map((v) => ({ ...v, last: false })),
    issuesView: { ...ISSUES_VIEW_DEFAULT, layout: "list", sort: "due", sorts: [{ by: "due", desc: false }] },
    ownView: { name: "My day", view: { ...ISSUES_VIEW_DEFAULT, layout: "list" }, index: 1, last: true },
  },
  play: async () => {
    const trigger = await page().findByRole("button", { name: "Options for My day" }, { timeout: 5000 });
    await userEvent.click(trigger);
    await expect(await page().findByRole("menu", {}, { timeout: 5000 })).toBeVisible();
  },
});

export const NamedViewMenuOpen: StoryObj = screen(path, { state: { issueViews }, play: openViewMenu });

/** "Assigned to me" on the view, with the menu that takes it off. */
export const AssignedToMe: StoryObj = screen(path, {
  state: {
    issueViews: issueViews.map((v) => ({ ...v, last: false })),
    issuesView: { ...ISSUES_VIEW_DEFAULT, layout: "list", assignedToMe: true },
  },
  prepare: async (api) => {
    for (const number of [128, 131]) {
      const task = await api.issues.get(ORG_ID, number);
      await api.issues.update(ORG_ID, task.id, { assignees: [{ type: "person", id: "u-walter" }] });
    }
  },
  play: async () => {
    await userEvent.click(await page().findByRole("button", { name: "Filter" }, { timeout: 5000 }));
    await expect(await page().findByRole("menu", {}, { timeout: 5000 })).toBeVisible();
  },
});

export const NewViewDialog: StoryObj = screen(path, {
  state: { issueViews },
  play: async () => {
    await userEvent.click(await page().findByRole("button", { name: "New view" }, { timeout: 5000 }));
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

export const DeleteViewDialog: StoryObj = screen(path, {
  state: { issueViews },
  play: async () => {
    await openViewMenu();
    await userEvent.click(page().getByRole("menuitem", { name: "Delete" }));
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

export const DisplayMenuOpen: StoryObj = screen(path, {
  play: async () => {
    const [trigger] = await page().findAllByRole("button", { name: /^Display: / }, { timeout: 5000 });
    await userEvent.click(trigger as HTMLElement);
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** Ordered by three fields, the choices open over the list whose names say each one's place. */
export const SortedByThreeFields: StoryObj = screen(path, {
  state: {
    issuesView: {
      ...ISSUES_VIEW_DEFAULT,
      layout: "list",
      sort: "priority",
      sorts: [
        { by: "priority", desc: true },
        { by: "due", desc: false },
        { by: "assignee", desc: true },
      ],
    },
  },
  play: async () => {
    const [trigger] = await page().findAllByRole("button", { name: /^Display: / }, { timeout: 5000 });
    await userEvent.click(trigger as HTMLElement);
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

export const NewTaskDialog: StoryObj = screen(path, {
  play: async () => {
    const [button] = await page().findAllByRole("button", { name: "New task" }, { timeout: 5000 });
    await userEvent.click(button as HTMLElement);
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** A group picked from its heading, with who has its tasks open: a dash for whoever has only some of them. */
export const SeveralPicked: StoryObj = screen(path, {
  state: { issuesView: { ...ISSUES_VIEW_DEFAULT, layout: "list" } },
  play: async () => {
    const box = await page().findByRole("checkbox", { name: "Select To do" }, { timeout: 5000 });
    await userEvent.click(box);
    const bar = await page().findByRole("toolbar", { name: "Selected items" }, { timeout: 5000 });
    const assignee = within(bar).queryByRole("button", { name: "Assignee" });
    if (!assignee) return;
    await userEvent.click(assignee);
    await expect(await page().findByRole("dialog", { name: "Assignee" }, { timeout: 5000 })).toBeVisible();
  },
});

/** Sprints of a week around the fake workspace's day, the tasks spread over the last one, this one and the next. */
const sprinted: Parameters<typeof screen>[1] = {
  state: {
    issuesView: {
      ...ISSUES_VIEW_DEFAULT,
      layout: "list",
      group: "sprint",
      slice: "assignee",
      sort: "stage",
      sorts: [
        { by: "stage", desc: false },
        { by: "priority", desc: true },
      ],
      fields: { ...ISSUES_VIEW_DEFAULT.fields, project: false, criteria: false, pullRequest: false },
    },
  },
  prepare: async (api) => {
    const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000).toISOString().slice(0, 10);
    const project = await api.issues.createProject(ORG_ID, { name: "Storefront", color: "teal" });
    const sprints = await api.issues.saveSprints(
      ORG_ID,
      project.id,
      [-9, -2, 5].map((n, k) => ({ name: `Sprint 26.${50 + k}`, startDate: day(n), days: 7 })),
    );
    const tasks = await api.issues.list(ORG_ID);
    for (const [k, task] of tasks.entries()) {
      await api.issues.update(ORG_ID, task.id, { projectId: project.id });
      const at = task.status === "done" ? 0 : k % 4 === 3 ? 2 : 1;
      await api.issues.update(ORG_ID, task.id, { sprintId: sprints[at]?.id });
    }
  },
};

/** One panel to look at a person's tasks at a time, the tasks by sprint beside it. */
export const SlicedByAssignee: StoryObj = { ...screen(path, sprinted), tags: ["mid-width"] };

/** The same on the board: a column per sprint. */
export const BoardBySprint: StoryObj = screen(path, {
  ...sprinted,
  state: { issuesView: { ...ISSUES_VIEW_DEFAULT, group: "sprint", slice: "assignee" } },
});

/** A project shared from GitHub with its own priorities and areas. */
const withFields: Parameters<typeof screen>[1] = {
  state: {
    issuesView: {
      ...ISSUES_VIEW_DEFAULT,
      layout: "list",
      group: "priority",
      slice: "field:00000000-0000-7000-8000-0000000000f2",
      fields: { ...ISSUES_VIEW_DEFAULT.fields, project: false, criteria: false, pullRequest: false, due: false },
    },
  },
  prepare: async (api) => {
    const project = await api.issues.createProject(ORG_ID, { name: "Storefront", color: "teal" });
    const option = (id: string, name: string, color: string, level?: "low" | "normal" | "high") => ({
      id,
      name,
      color,
      ...(level ? { level } : {}),
    });
    const priority = {
      id: "00000000-0000-7000-8000-0000000000f1",
      kind: "priority" as const,
      name: "Priority",
      options: [
        option("p1", "Low", "graphite", "low"),
        option("p2", "Medium", "amber", "normal"),
        option("p3", "High", "#e8730c", "high"),
        option("p4", "Maximum", "#d1242f", "high"),
      ],
    };
    const area = {
      id: "00000000-0000-7000-8000-0000000000f2",
      kind: "select" as const,
      name: "Area",
      options: [option("a1", "App", "#d1242f"), option("a2", "Web", "green"), option("a3", "Dashboard", "amber")],
    };
    const labels = {
      id: "00000000-0000-7000-8000-0000000000f3",
      kind: "labels" as const,
      name: "Labels",
      options: [
        option("automated-crashlytics", "automated-crashlytics", "#b60205"),
        option("bug", "bug", "#d73a4a"),
        option("feature", "feature", "#0e8a16"),
        option("enhancement", "enhancement", "#a2eeef"),
        option("dependencies", "dependencies", "#0366d6"),
      ],
    };
    const labeled = [
      ["automated-crashlytics", "bug"],
      ["feature"],
      ["enhancement", "dependencies", "bug"],
      ["here only"],
    ];
    api.issues.sprints = async () => [
      {
        projectId: project.id,
        github: { url: null },
        unplannedColumns: [],
        sprints: [],
        fields: [priority, area, labels],
      },
    ];
    const list = api.issues.list;
    // Its board reads the project's tasks, each with something in both fields.
    api.issues.projects = async () => ({ projects: [{ ...project, open: 5 }], unfiled: 0 });
    api.issues.list = async (orgId) =>
      (await list(orgId)).map((i, k) => {
        const [p, a] = [priority.options[(k + 1) % 4], area.options[k % 3]];
        return {
          ...i,
          project,
          priority: p?.level ?? "normal",
          labels: labeled[k % labeled.length] ?? [],
          fields: [
            ...(p ? [{ id: priority.id, kind: priority.kind, name: priority.name, value: p }] : []),
            ...(a ? [{ id: area.id, kind: area.kind, name: area.name, value: a }] : []),
          ],
        };
      });
  },
};

/** Its own scale names the groups and its areas split them. */
export const ProjectFields: StoryObj = screen(path, {
  ...withFields,
  play: async () => {
    const [chip] = await page().findAllByRole("button", { name: /^Project/ }, { timeout: 5000 });
    await userEvent.click(chip as HTMLElement);
    await userEvent.click(await page().findByRole("option", { name: /Storefront/ }, { timeout: 5000 }));
    await expect(await page().findByRole("region", { name: "Maximum" }, { timeout: 5000 })).toBeVisible();
  },
});

/** The colors its GitHub project gives the stages, priorities, areas and labels, in the list and on the board. */
const colorful = (layout: "list" | "board") =>
  screen(path, {
    ...withFields,
    state: {
      issuesView: {
        ...ISSUES_VIEW_DEFAULT,
        layout,
        group: layout === "list" ? "assignee" : "stage",
        fields: { ...ISSUES_VIEW_DEFAULT.fields, criteria: false, pullRequest: false, due: false },
      },
    },
  });
export const Colors: StoryObj = colorful("list");
export const ColorsOnTheBoard: StoryObj = colorful("board");

/** A task's own fields, labels and subtasks. */
export const TaskFields: StoryObj = {
  ...screen(`${path}?open=131`, {
    ...withFields,
    play: async () => {
      await expect(await page().findByRole("combobox", { name: "Area" }, { timeout: 5000 })).toBeVisible();
      await userEvent.click(await page().findByRole("button", { name: /^Labels/ }, { timeout: 5000 }));
      await expect(await page().findByRole("dialog", { name: "Labels" }, { timeout: 5000 })).toBeVisible();
    },
  }),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/issues/", files: ["pages/IssueFields.tsx"] } },
};

export const SprintsOfAProject: StoryObj = screen(path, {
  ...sprinted,
  play: async () => {
    const [chip] = await page().findAllByRole("button", { name: /^Project/ }, { timeout: 5000 });
    await userEvent.click(chip as HTMLElement);
    await userEvent.click(await page().findByRole("option", { name: /Storefront/ }, { timeout: 5000 }));
    await userEvent.click(await page().findByRole("button", { name: "More options" }, { timeout: 5000 }));
    await userEvent.click(await page().findByRole("menuitem", { name: "Sprints" }, { timeout: 5000 }));
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

const taskDescription = "Meetings\nReplies\nMessages";

/** A card opened in the details dialog (`?open=<number>`). */
export const TaskDetailsDialog: StoryObj = screen(`${path}?open=131`, {
  prepare: async (api) => {
    const task = await api.issues.get(ORG_ID, 131);
    await api.issues.update(ORG_ID, task.id, { description: taskDescription });
  },
  play: async () => {
    const dialog = await page().findByRole("dialog", {}, { timeout: 5000 });
    const description = await within(dialog).findByText(/Meetings\s+Replies\s+Messages/);
    await expect(description.innerText).toBe(taskDescription);
  },
});

function syncState(state: "pending" | "error"): StoryObj {
  return screen(`${path}/128`, {
    prepare(api) {
      const get = api.issues.get;
      api.issues.get = async (...args) => ({
        ...(await get(...args)),
        project: { id: "shared", name: "Storefront", color: "teal", archived: false },
        githubSync: { draft: false, state, lastSuccess: null },
      });
    },
  });
}

export const GitHubPending = syncState("pending");
export const GitHubFailed = syncState("error");

/** A task's conversation on a project shared from GitHub: a comment written there, one sent from here, the switch on. */
export const CommentsOnGitHub: StoryObj = {
  ...screen(`/org/${ORG_ID}/issues/131`, {
    prepare: async (api) => {
      const task = await api.issues.get(ORG_ID, 131);
      const at = await api.issues.conversation(ORG_ID, task.id);
      const url = "https://github.com/acme/api/issues/9#issuecomment-1";
      const said: Message[] = [];
      const says = (id: string, minutes: number, rest: Partial<Message>) =>
        said.push({
          id,
          channelId: at.channelId,
          threadId: at.rootId,
          mentionedAgentIds: [],
          agentRunId: null,
          createdAt: new Date(NOW.getTime() - minutes * 60_000).toISOString(),
          ...rest,
        } as Message);
      says("gh-1", 40, {
        author: { type: "app", id: "gh" },
        body: "It also happens on Safari.",
        meta: {
          app: { id: "gh", name: "GitHub", color: "graphite", sender: "maya-dev" },
          githubComment: { way: "in", url, login: "maya-dev" },
        },
      });
      says("gh-2", 30, {
        author: { type: "person", id: "u-joao" },
        body: "Thanks, the fix ships today.",
        meta: { githubComment: { way: "out", url } },
      });
      says("gh-3", 20, {
        author: { type: "person", id: "u-joao" },
        body: "Closing it once it is live.",
        meta: { githubComment: { way: "out", url: null, state: "failed" } },
      });
      const messages = api.chat.messages;
      api.chat.messages = async (org, channel, options) => [
        ...(await messages(org, channel, options)),
        ...(options?.threadId === at.rootId ? said : []),
      ];
      const get = api.threads.get;
      api.threads.get = async (...args) => ({
        ...(await get(...args)),
        github: { repository: "acme/api", public: false },
      });
    },
    play: async () => {
      const [open] = await page().findAllByRole("button", { name: /Conversation/ }, { timeout: 5000 });
      await userEvent.click(open as HTMLElement);
      await userEvent.click(await page().findByRole("switch", { name: "Also on GitHub" }, { timeout: 5000 }));
      await expect(await page().findByText("As a comment in acme/api")).toBeVisible();
    },
  }),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/issues/$number", files: ["pages/IssuePage.tsx"] } },
};

/** The details dialog's ⋯: its conversation, its own page, and Delete task. */
export const TaskDetailsMenu: StoryObj = {
  ...screen(`${path}?open=131`, {
    play: async () => {
      await page().findByRole("dialog", {}, { timeout: 5000 });
      const [more] = await page().findAllByRole("button", { name: "More options" }, { timeout: 5000 });
      await userEvent.click(more as HTMLElement);
      await expect(await page().findByRole("menu", {}, { timeout: 5000 })).toBeVisible();
    },
  }),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/issues/", files: ["pages/IssuePage.tsx"] } },
};

/** Ada's and Atlas's work stopped. */
const stalledWork: Parameters<typeof screen>[1] = {
  prepare: (api) => {
    const list = api.issues.list;
    const since = new Date(NOW.getTime() - 40 * 60_000).toISOString();
    api.issues.list = async (orgId, filters) =>
      (await list(orgId, filters)).map((i) =>
        i.work
          ? { ...i, work: { ...i.work, state: "stalled" as const } }
          : i.number === 131
            ? { ...i, work: { agentId: ATLAS_ID, runId: null, state: "stalled" as const, since, steps: [] } }
            : i,
      );
  },
};

/** Stopped work is a quiet count among the page's counts, never a strip over the board; each card says it quietly. */
export const Stalled: StoryObj = screen(path, {
  ...stalledWork,
  play: async () => {
    await expect(await onPage(".issues-countlink")).toBeVisible();
  },
});

/** The count opened: each stopped task, when it stopped and its own Continue, one Continue all at the foot. */
export const StalledOpen: StoryObj = screen(path, {
  ...stalledWork,
  play: async () => {
    await userEvent.click(await onPage(".issues-countlink"));
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

const privateBoard = "00000000-0000-7000-8000-000000000001";
export const PrivateIssueReview: StoryObj = {
  ...screen(`${path}?project=${privateBoard}`, {
    prepare(api) {
      api.issues.projects = async () => ({
        projects: [{ id: privateBoard, name: "Support", archived: false, color: "teal", open: 0 }],
        unfiled: 0,
      });
      api.githubApp.info = async () => ({
        installable: true,
        installations: [
          {
            id: "app",
            installationId: 10,
            accountLogin: "sample-org",
            accountType: "Organization",
            repositorySelection: "selected",
            suspended: false,
            createdAt: NOW.toISOString(),
          },
        ],
      });
      api.issues.privateProject = async (_, __, input) =>
        input.number
          ? { projects: [], items: [], destinations: [{ id: "repo", name: "sample-org/support" }] }
          : { projects: [{ id: "P", title: "Triage", number: 8 }], items: [] };
      api.issues.privateWrite = async () => ({ updated: true });
    },
    play: async () => {
      const [more] = await page().findAllByRole("button", { name: "More options" }, { timeout: 5000 });
      await userEvent.click(more as HTMLElement);
      await userEvent.click(await page().findByRole("menuitem", { name: "Edit project" }));
      const dialog = within(await page().findByRole("dialog", { name: "Edit project" }));
      await userEvent.click(await dialog.findByText("GitHub Projects"));
      const installs = await dialog.findAllByText("sample-org");
      await userEvent.click(installs[1] as HTMLElement);
      await userEvent.click(await dialog.findByText("Triage #8"));
      await userEvent.click(await dialog.findByText("Create a private issue"));
      await userEvent.type(await dialog.findByRole("textbox", { name: "New title" }), "Review the welcome email");
      await userEvent.type(
        await dialog.findByRole("textbox", { name: "Issue description" }),
        "Check the support link on phones.",
      );
      await userEvent.click(await dialog.findByText("sample-org/support"));
      await userEvent.click(await dialog.findByText("Review change"));
      await expect(await dialog.findByText(/https:\/\/github.com\/sample-org\/support/)).toBeVisible();
    },
  }),
  parameters: {
    layout: "fullscreen",
    covers: { route: "/org/$orgId/issues/", files: ["pages/IssueProjects.tsx", "pages/PrivateIssue.tsx"] },
  },
};

/** One GitHub organization with two boards, a public one and a private one, and two repositories. */
const githubProjects: Parameters<typeof screen>[1] = {
  prepare(api) {
    api.githubApp.info = async () => ({
      installable: true,
      installations: [
        {
          id: "app",
          installationId: 10,
          accountLogin: "sample-org",
          accountType: "Organization",
          repositorySelection: "selected",
          suspended: false,
          createdAt: NOW.toISOString(),
        },
      ],
    });
    api.issues.manageProject = async () => ({ status: null });
    api.issues.discoverProjects = async (_, __, input) => ({
      projects: [{ id: "P", title: "Roadmap", number: 5 }],
      repositories: [
        { id: "R1", name: "sample-org/web" },
        { id: "R2", name: "sample-org/api" },
      ],
      fields: input.number ? [{ id: "S", name: "Status", dataType: "SINGLE_SELECT", options: [] }] : [],
    });
    api.issues.privateProject = async () => ({ projects: [{ id: "Q", title: "Support", number: 8 }], items: [] });
    api.issues.projectCounts = async () => ({ total: 214, included: 37, excluded: 177, past: 3 });
  },
};

const openNewProject = async () => {
  const [chip] = await page().findAllByRole("button", { name: /^Project/ }, { timeout: 5000 });
  await userEvent.click(chip as HTMLElement);
  await userEvent.click(await page().findByText("New project", {}, { timeout: 5000 }));
  return within(await page().findByRole("dialog", { name: "New project" }, { timeout: 5000 }));
};

/** "New project" with "Create GitHub Project" chosen: its destination under it, the one organization already in. */
export const NewGitHubProject: StoryObj = screen(path, {
  ...githubProjects,
  play: async () => {
    const dialog = await openNewProject();
    await userEvent.click(await dialog.findByRole("radio", { name: /Create GitHub Project/ }));
    await expect(await dialog.findByRole("combobox", { name: "GitHub organization" })).toHaveTextContent("sample-org");
  },
});

/** After "Save and connect": the board picked, then its repositories, what to sync and how, the mapping folded. */
export const ConnectGitHubProject: StoryObj = screen(path, {
  ...githubProjects,
  play: async () => {
    const dialog = await openNewProject();
    await userEvent.click(await dialog.findByRole("radio", { name: /Connect GitHub Project/ }));
    await userEvent.type(dialog.getByLabelText("Name"), "Roadmap");
    await userEvent.click(dialog.getByRole("button", { name: "Save and connect" }));
    const saved = await page().findByText(/Project saved/, {}, { timeout: 5000 });
    const step = within(saved.closest<HTMLElement>('[role="dialog"]') ?? document.body);
    await userEvent.click(await step.findByText("Roadmap #5", {}, { timeout: 5000 }));
    await userEvent.click(await step.findByRole("checkbox", { name: "sample-org/web" }, { timeout: 5000 }));
    await userEvent.click(await step.findByRole("button", { name: "Count matching issues" }));
    await expect(await step.findByText("How to sync")).toBeVisible();
  },
});

/** A project shared from GitHub as tasks, its settings open on what its agents may do. */
const agentPermissions = (
  agent: string,
  then: (dialog: ReturnType<typeof within>, t: ReturnType<typeof storyI18n>["t"]) => Promise<void>,
): StoryObj =>
  screen(path, {
    prepare: async (api) => {
      const project = await api.issues.createProject(ORG_ID, { name: "Storefront", color: "teal" });
      api.issues.projects = async () => ({ projects: [{ ...project, open: 5 }], unfiled: 0 });
      const repositories = [
        { id: "web", name: "acme/storefront", private: true },
        { id: "jobs", name: "acme/a-repository-with-a-very-long-name-for-background-jobs", private: true },
      ];
      api.issues.teamBoard = async () => ({
        status: {
          state: "active",
          number: 4,
          failures: 0,
          lastSuccess: NOW.toISOString(),
          syncing: false,
          repositories,
          defaultRepository: "web",
          audience: { roleIds: [], userIds: [] },
          tasks: 27,
        },
      });
      api.issues.taskAgents = async () => ({
        agents: [
          { agentId: ADA_ID, name: "Ada", enabled: true, revision: "1", repositoryIds: ["web"], actions: ["create"] },
          { agentId: ATLAS_ID, name: "Atlas", enabled: false, revision: "1", repositoryIds: [], actions: [] },
        ],
        repositories,
      });
      api.issues.setTaskAgent = api.issues.taskAgents;
    },
    play: async (context) => {
      const { t } = storyI18n(context);
      const wait = { timeout: 5000 };
      const [chip] = await page().findAllByRole(
        "button",
        { name: (label) => label.startsWith(t("issues.projects.label")) },
        wait,
      );
      await userEvent.click(chip as HTMLElement);
      await userEvent.click(await page().findByRole("option", { name: /^Storefront/ }, wait));
      await userEvent.click(
        await page().findByRole(
          "button",
          { name: (label) => label.startsWith(`GitHub · ${t("githubApp.state_active")}`) },
          wait,
        ),
      );
      await userEvent.click(await page().findByRole("button", { name: t("githubApp.setup.settings") }, wait));
      const dialog = within(await page().findByRole("dialog", { name: "Storefront" }, wait));
      await userEvent.click(await dialog.findByText(t("githubApp.taskAgents.heading"), {}, wait));
      await userEvent.click(
        await dialog.findByRole(
          "combobox",
          { name: (label) => label.startsWith(t("githubApp.taskAgents.agent")) },
          wait,
        ),
      );
      await userEvent.click(await page().findByRole("option", { name: new RegExp(`^${agent}`) }, wait));
      await then(dialog, t);
    },
  });

/** A choice not saved yet: another agent waits, and Save is on. */
export const AgentPermissions: StoryObj = agentPermissions("Ada", async (dialog, t) => {
  await userEvent.click(await dialog.findByRole("checkbox", { name: t("githubApp.taskAgents.action_close") }));
  await expect(await dialog.findByRole("button", { name: t("githubApp.taskAgents.save") })).toBeEnabled();
});

/** Its own switch is off: where to turn it on. */
export const AgentPermissionsOff: StoryObj = agentPermissions("Atlas", async (dialog, t) => {
  await expect(await dialog.findByRole("link", { name: t("githubApp.taskAgents.openAgent") })).toBeVisible();
});
