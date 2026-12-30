import { expect, test } from "bun:test";
import { meWithRole, seedState, show, words } from "../render";

const { IssueScreen } = await import("../../src/features/issues/IssueScreen");

for (const status of ["pending", "error"] as const) {
  test(`a person without project settings sees the GitHub result on the task: ${status}`, async () => {
    const state = seedState();
    meWithRole(state, ["post"]);
    await show(<IssueScreen number={128} />, {
      state,
      server: (api) => {
        const get = api.issues.get;
        api.issues.get = async (...args) => ({
          ...(await get(...args)),
          project: { id: "shared", name: "Product", color: "blue", archived: false },
          githubSync: { draft: false, state: status, lastSuccess: null },
        });
      },
    });
    const text = words();
    expect(text).toContain(status === "pending" ? "Sync pending" : "Sync error");
    expect(text.includes("Project managers can retry sync")).toBe(status === "error");
    expect(text).not.toContain("Manage GitHub sync");
  });
}
