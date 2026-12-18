import { expect, jest, spyOn, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import * as readers from "../src/api/github-reader";
import { keys } from "../src/api/keys";
import { applyIssueEvent } from "../src/api/queries";

test("GitHub access changes evict immediately, ordinary updates share a refresh in the correct workspace", () => {
  const qc = new QueryClient();
  const refresh = spyOn(readers, "refreshGithubCards");
  const here = keys.githubApp("here"),
    other = keys.githubApp("other");
  qc.setQueryData(here, {});
  qc.setQueryData(other, {});
  jest.useFakeTimers();
  try {
    for (let i = 0; i < 50; i++) applyIssueEvent(qc, "here", { type: "github.invalidate" });
    expect(refresh).not.toHaveBeenCalled();
    jest.advanceTimersByTime(6000);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith("here", undefined, true);
    applyIssueEvent(qc, "here", { type: "github.access" });
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(qc.getQueryState(here)?.isInvalidated).toBe(true);
    expect(qc.getQueryState(other)?.isInvalidated).toBe(false);
  } finally {
    refresh.mockRestore();
    qc.clear();
    jest.useRealTimers();
  }
});
