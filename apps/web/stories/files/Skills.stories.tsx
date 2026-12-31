import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { ADA_ID, ORG_ID } from "../../test/fake-api";
import { configurationLibrary, type LibraryLook, MANY_RESOURCES } from "../../test/fakes/configuration-library";
import { dialogOpen, openMenu, press } from "../plays";
import { filesScreen as screen } from "./page";

const meta = {
  title: "Web/Files/Skills",
  parameters: {
    covers: {
      route: "/org/$orgId/skills/",
      desktop: ["components/skills/ConfigurationDialog.tsx#ConfigurationDialog"],
      files: [
        "components/skills/SkillsPage.tsx",
        "components/skills/ConfigurationDialog.tsx",
        "components/skills/ConfigurationLauncher.tsx",
        "components/skills/SkillAgentsDialog.tsx",
        "components/skills/SkillPage.tsx",
        "components/skills/TeachSkillDialog.tsx",
        "components/Skills.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const skills = `/org/${ORG_ID}/skills`;
const page = () => within(document.body);

/** What the team knows: each skill, where it came from and how many agents use it. */
export const List: StoryObj = screen(skills, {});

/** The skills couldn't be read: what happened and Try again, never an empty library. */
export const ListFailed: StoryObj = screen(skills, {
  prepare: (api) => {
    api.skills.list = async () => {
      throw new Error("offline");
    };
  },
});

/** No skill yet. */
export const Empty: StoryObj = screen(skills, {
  prepare: (api) => {
    api.skills.list = async () => [];
  },
});

/** What one agent knows and what it could learn. */
export const ForAgent: StoryObj = screen(`${skills}?for=${ADA_ID}`, {});

/** A search that finds nothing. */
export const NoResults: StoryObj = screen(skills, {
  play: async () => {
    const [search] = await page().findAllByRole("searchbox", { name: "Search skills" }, { timeout: 5000 });
    await userEvent.type(search as HTMLElement, "zzzz-nothing");
    await page().findByText(/Nothing found for/, {}, { timeout: 5000 });
  },
});

/** Teach something new: from a GitHub link, a .zip or written here. */
export const Teach: StoryObj = screen(`${skills}?teach=1`, {
  play: async () => {
    await dialogOpen();
  },
});

/** Install a skill someone already wrote, from its GitHub link. */
export const Install: StoryObj = screen(skills, {
  play: async () => {
    await openMenu(/^More actions$/);
    await press("Bring from a GitHub link", "menuitem");
    await dialogOpen();
  },
});

/** One skill: its text, files, versions, the agents that use it and an update waiting from its link. */
export const Detail: StoryObj = {
  ...screen(skills, {
    play: async () => {
      const [first] = await page().findAllByRole("link", { name: /PR review/ }, { timeout: 5000 });
      await userEvent.click(first as HTMLElement);
      await page().findByText("How to do it", {}, { timeout: 5000 });
    },
  }),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/skills/$skillId" } },
};

/** A password typed into a skill's text: saving asks first. */
export const PasswordInText: StoryObj = screen(skills, {
  play: async () => {
    const [first] = await page().findAllByRole("link", { name: /PR review/ }, { timeout: 5000 });
    await userEvent.click(first as HTMLElement);
    await userEvent.click(await page().findByRole("radio", { name: "Edit" }, { timeout: 5000 }));
    await userEvent.type(await page().findByRole("textbox", { name: "Text" }), " Sign in with password: blue-kite-42");
    await press(/^Save as v/);
    await dialogOpen("This looks like a key or password");
  },
});

/** A skill's ⋯ in the list: "Teach another agent" opens who has it, over the list. */
export const RowTeach: StoryObj = screen(skills, {
  play: async () => {
    await openMenu(/PR review$/);
    await press("Teach another agent", "menuitem");
    await dialogOpen();
  },
});

/** The agents dialog on a skill. */
export const DetailAgents: StoryObj = screen(skills, {
  play: async () => {
    const [first] = await page().findAllByRole("link", { name: /PR review/ }, { timeout: 5000 });
    await userEvent.click(first as HTMLElement);
    await page().findByText("How to do it", {}, { timeout: 5000 });
    await press("Teach another agent");
    await dialogOpen();
  },
});

/** The configuration dialog on made-up sources, then what a person presses in it, one after the other. */
const sources = (
  steps: (string | RegExp)[],
  look: LibraryLook = {},
  then?: () => Promise<unknown>,
  tags = ["narrow"],
) => ({
  ...screen(skills, {
    prepare: (api) => {
      api.configuration = configurationLibrary(ADA_ID, look).configuration;
    },
    play: async () => {
      await press("Configuration sources");
      await dialogOpen();
      for (const step of steps) await press(step);
      await then?.();
    },
  }),
  tags,
});
const TEAM = /^Product team skills/;
const EMPTY_SOURCE = {
  revision: 0,
  lastSyncAt: null,
  credential: null,
  pending: [],
  counts: { skill: 0, instructions: 0, "mcp-server": 0 },
};

/** Every source with its state: active, paused, new, an independent copy and a disconnected one. */
export const ConfigurationSources: StoryObj = sources([], {}, () => page().findByText("Experiments"));
export const ConfigurationAccessSpanish: StoryObj = {
  ...screen(skills, {
    locale: "es",
    prepare: (api) => {
      api.configuration = configurationLibrary(ADA_ID, { resources: MANY_RESOURCES, noAccess: true }).configuration;
    },
    play: async () => {
      await press("Fuentes de configuración");
      await dialogOpen();
      await press(TEAM);
      await press("Agentes");
      await press(/^Ada/);
      await page().findByText("Mostrar más");
    },
  }),
  tags: ["narrow"],
};
export const ConfigurationLoading: StoryObj = sources([], { hangs: () => true });
export const ConfigurationFailed: StoryObj = sources([], { fails: () => true }, () => page().findByText("Try again"));
export const ConfigurationEmpty: StoryObj = sources([], { sources: [] }, () => page().findByText("No sources yet"));
export const ConfigurationNew: StoryObj = sources(["Add a source"], {}, () => page().findByLabelText("Source name"));
export const ConfigurationOverview: StoryObj = sources([TEAM], {}, () => page().findByText("Last successful sync"));
/** A long source name sits beside the page heading and the way back, below the desktop window controls. */
export const ConfigurationDesktop: StoryObj = {
  ...screen(skills, {
    desktop: { platform: "windows" },
    prepare: (api) => {
      api.configuration = configurationLibrary(ADA_ID, {
        status: { name: "Product team skills for onboarding, planning and release management" },
      }).configuration;
    },
    play: async () => {
      await press("Configuration sources");
      await dialogOpen();
      await press(TEAM);
      await page().findByText("Last successful sync");
    },
  }),
  tags: ["fixed-size"],
};
/** Nothing sent yet: the next step is its credential. */
export const ConfigurationFirstSync: StoryObj = sources([TEAM], { status: EMPTY_SOURCE }, () =>
  page().findByText(/save it in your publisher/),
);
export const ConfigurationExpired: StoryObj = sources(
  [TEAM],
  {
    status: { ...EMPTY_SOURCE, credential: { expiresAt: "2024-01-01T15:00:00Z", scopes: ["read"] } },
  },
  () => page().findByText(/credential expired/),
);
export const ConfigurationPaused: StoryObj = sources([/^Shared instructions/], {}, () =>
  page().findByText(/While paused/),
);
export const ConfigurationResources: StoryObj = sources([TEAM, "Resources"], {}, () =>
  page().findByText("house-style"),
);
export const ConfigurationNoResources: StoryObj = sources([TEAM, "Resources"], { resources: [] }, () =>
  page().findByText("No resources yet"),
);
export const ConfigurationResource: StoryObj = sources([TEAM, "Resources", /^code-review/], {}, () =>
  page().findByText("SKILL.md"),
);
export const ConfigurationReview: StoryObj = sources([TEAM, /^Review changes/], {}, () =>
  page().findByText("Plan digest"),
);
/** A plan nobody can approve yet, and why. */
export const ConfigurationReviewBlocked: StoryObj = sources(
  [TEAM, /^Review changes/],
  {
    review: {
      missingBlobs: ["sha256:0"],
      conflicts: [{ kind: "skill", id: "incident-summary", reason: "name_in_use" }],
    },
  },
  () => page().findByText("Plan digest"),
);
export const ConfigurationCompare: StoryObj = sources([TEAM, /^Review changes/, /^code-review/], {}, () =>
  page().findByText(/missing tests/),
);
export const ConfigurationApprove: StoryObj = sources([TEAM, /^Review changes/, "Approve plan"], {}, () =>
  dialogOpen("Approve plan"),
);
export const ConfigurationAgents: StoryObj = sources([TEAM, "Agents"], {}, () => page().findByText("Desk assistant"));
export const ConfigurationAgent: StoryObj = sources([TEAM, "Agents", /^Ada/], {}, () =>
  page().findByText("Include automatically"),
);
/** Synced, but nothing was given to this agent yet. */
export const ConfigurationNoAccess: StoryObj = sources([TEAM, "Agents", /^Ada/], { noAccess: true }, () =>
  page().findByText(/cannot use anything/),
);
export const ConfigurationMany: StoryObj = sources(
  [TEAM, "Agents", /^Ada/],
  { resources: MANY_RESOURCES, noAccess: true },
  () => page().findByText("Load more"),
);
/** Choosing Allow for an external agent still needs a separate confirmation before it can be saved. */
export const ConfigurationExternal: StoryObj = sources(
  [TEAM, "Agents", /^Desk assistant/, /^code-review/],
  {},
  async () => {
    await userEvent.click(await page().findByRole("radio", { name: "Allow" }));
    await page().findByRole("checkbox", { name: /Allow this external provider/ });
  },
);
/** A type just turned on: what each resource would be, not checked or saved yet. */
export const ConfigurationAccessUnsaved: StoryObj = sources([TEAM, "Agents", /^Ada/], { noAccess: true }, async () => {
  await userEvent.click(await page().findByRole("checkbox", { name: "Skills" }));
  await page().findAllByText("Not saved");
});
export const ConfigurationServer: StoryObj = sources([TEAM, "Agents", /^Ada/, /^issue-tracker/], {}, () =>
  page().findByText("Connection"),
);
export const ConfigurationHistory: StoryObj = sources([TEAM, "History"], {}, () => page().findByText("Revision 11"));
/** A refresh can fail while the last successful history and the way to retry stay in view. */
export const ConfigurationRefreshFailed: StoryObj = {
  ...screen(skills, {
    prepare: (api) => {
      let loaded = false;
      api.configuration = configurationLibrary(ADA_ID, {
        fails: (key) => {
          if (key !== "GET history") return false;
          if (loaded) return true;
          loaded = true;
          return false;
        },
      }).configuration;
    },
    play: async () => {
      await press("Configuration sources");
      await dialogOpen();
      await press(TEAM);
      await press("History");
      await page().findByText("Revision 11");
      await press("Refresh");
      await page().findByRole("button", { name: "Try again" });
    },
  }),
  tags: ["narrow"],
};
export const ConfigurationSettings: StoryObj = sources([TEAM, "Settings"], {}, () =>
  page().findByText("Sharing limit"),
);
export const ConfigurationCredential: StoryObj = sources([TEAM, "Settings", "Replace credential"], {}, () =>
  page().findByText("What it can do"),
);
/** Shown once, never again. */
export const ConfigurationSecret: StoryObj = sources(
  ["New publisher", "Create credential", "Create credential"].map((name) => new RegExp(`^${name}`)),
  {},
  () => page().findByText("ecs_example-only"),
);
export const ConfigurationDisconnect: StoryObj = sources([TEAM, "Settings", "Disconnect source"], {}, () =>
  page().findByText("Agents that lose access"),
);
/** Saved but refused: what was written stays, with the reason over the button. */
export const ConfigurationNotSaved: StoryObj = sources(
  [TEAM, "Settings"],
  { fails: (key) => key === "PATCH" },
  async () => {
    const name = await page().findByLabelText("Source name");
    await userEvent.type(name, " 2");
    await press("Save changes");
    await page().findByRole("alert");
  },
);
/** Leaving with something unsaved asks first. */
export const ConfigurationUnsaved: StoryObj = sources([TEAM, "Settings"], {}, async () => {
  await userEvent.type(await page().findByLabelText("Source name"), " 2");
  await press("History");
  await dialogOpen("Discard changes?");
});
