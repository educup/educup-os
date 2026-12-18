import { expect, test } from "bun:test";
import { githubRef } from "@agenteschat/live/github";
import { invalidateGitHubReads, publicGitHubReads } from "../src/git/github-resources";

const base = "https://github.com/example/demo";
test("route families preserve the original address", () => {
  for (const [suffix, kind] of Object.entries({
    "": "repository",
    "/issues/1": "issue",
    "/pull/2": "pull",
    "/commit/1234abc": "commit",
    "/actions/runs/3/job/4": "run",
    "/releases/tag/v1": "release",
    "/discussions/1": "discussion",
    "/pull/3#discussion_r42": "comment",
    "/blob/topic/demo/a.ts#L2-L8": "file",
    "/compare/main...head": "compare",
  })) {
    expect(githubRef(base + suffix)).toMatchObject({ kind, url: base + suffix });
  }
  expect(githubRef(base.replace(".com", ".com.example.com"))).toBeNull();
});
test("only concurrent requests by the same reader share a public read", async () => {
  let calls = 0;
  const read = publicGitHubReads({
    apiUrl: "https://example.com",
    fetch: Object.assign(
      async () => {
        calls++;
        return Response.json({ title: "Example" });
      },
      { preconnect: fetch.preconnect },
    ),
  });
  const scope = { orgId: "a", connection: "public", viewer: "b", grantVersion: "1" };
  const url = base + "/issues/1";
  const [first] = await Promise.all([read(scope, url), read(scope, url), read({ ...scope, viewer: "c" }, url)]);
  expect(first?.title).toBe("Example");
  expect(calls).toBe(2);
  await read(scope, url);
  expect(calls).toBe(3);
});
test("Development ignores reviews and checks on a previous head", async () => {
  const sha = "a".repeat(40);
  const read = publicGitHubReads({
    apiUrl: "https://example.com",
    fetch: Object.assign(
      async (input: Parameters<typeof fetch>[0]) => {
        const path = String(input);
        if (path.includes("check-runs"))
          return Response.json({
            check_runs: [
              { head_sha: "old", conclusion: "success" },
              { head_sha: sha, name: "build", conclusion: "failure" },
            ],
          });
        if (path.includes("/status?")) return Response.json({ sha, statuses: [] });
        if (path.includes("reviews"))
          return Response.json([
            { commit_id: "old", user: { id: 1 }, state: "APPROVED" },
            { commit_id: sha, user: { id: 2 }, state: "CHANGES_REQUESTED" },
          ]);
        return Response.json({ title: "Example", head: { sha }, state: "open" });
      },
      { preconnect: fetch.preconnect },
    ),
  });
  const card = await read({ orgId: "a", connection: "public", viewer: "b", grantVersion: "1" }, base + "/pull/1");
  expect(card?.description).toBe("open · aaaaaaa · CI × 1 · CHANGES_REQUESTED 1 · build failure");
});

test("rich reads bind reviews and jobs to their parent, keep exact anchors and exclude file contents", async () => {
  const scope = { orgId: "a", connection: "public", viewer: "u", grantVersion: "1" };
  const review = base + "/pull/2#pullrequestreview-56";
  const file = base + "/blob/feat/demo/src/app.ts#L2-L8";
  const http = {
    apiUrl: "https://example.com",
    fetch: Object.assign(
      async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/pulls/2/reviews/56"))
          return Response.json({ html_url: review, state: "APPROVED", user: { login: "ana" } });
        if (url.pathname.endsWith("/actions/jobs/9"))
          return Response.json({ run_id: 7, name: "build", conclusion: "failure" });
        if (url.pathname.endsWith("/contents/src/app.ts") && url.searchParams.get("ref") === "feat/demo")
          return Response.json({ type: "file", path: "src/app.ts", content: "never returned" });
        if (url.pathname.endsWith("/issues/6")) return Response.json({ title: "Original", pull_request: {} });
        if (url.pathname.endsWith("/pulls/6")) return Response.json({ title: "Converted", merged: true });
        if (url.pathname.endsWith("/compare/main...head")) return Response.json({ total_commits: 4, status: "ahead" });
        if (url.pathname === "/graphql") {
          expect(init?.method).toBe("POST");
          expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fixture");
          expect(JSON.parse(String(init?.body)).variables).toEqual({ name: "demo", owner: "example", number: 3 });
          return Response.json({
            data: {
              repository: {
                discussion: {
                  title: "Discuss",
                  category: { name: "Help" },
                  answerChosenAt: "today",
                  comments: { totalCount: 1 },
                  answer: { bodyText: "Works!" },
                },
              },
            },
          });
        }
        return new Response(null, { status: 404 });
      },
      { preconnect: fetch.preconnect },
    ),
  };
  const read = publicGitHubReads(http);
  expect(await read(scope, review)).toMatchObject({ url: review, title: "APPROVED" });
  expect(await read(scope, base + "/actions/runs/8/job/9")).toBeNull();
  expect(await read(scope, base + "/actions/runs/7/job/9")).toMatchObject({ title: "build", description: "failure" });
  const card = await read(scope, file);
  expect(card).toMatchObject({ url: file, title: "src/app.ts", description: "feat/demo · #L2-L8" });
  expect(JSON.stringify(card)).not.toContain("never returned");
  expect(await read(scope, base + "/issues/6")).toMatchObject({ title: "Converted", description: "merged" });
  expect(await read(scope, base + "/compare/main...head")).toMatchObject({
    title: "main...head",
    description: "ahead · commits 4",
  });
  expect(await read(scope, base + "/discussions/3")).toBeNull();
  expect(await publicGitHubReads(http, "fixture")(scope, base + "/discussions/3")).toMatchObject({
    title: "Discuss",
    description: "Help · answered · 1 · Works!",
  });
});

test("Development counts late failures, commit statuses and the last review on the head before long text", async () => {
  const sha = "b".repeat(40);
  const read = publicGitHubReads({
    apiUrl: "https://example.com",
    fetch: Object.assign(
      async (input: Parameters<typeof fetch>[0]) => {
        const path = String(input);
        const second = path.includes("&page=2");
        if (path.includes("check-runs"))
          return Response.json({
            total_count: 51,
            check_runs: second
              ? [{ head_sha: sha, name: "late", conclusion: "failure" }]
              : Array(50).fill({ head_sha: sha, name: "build", conclusion: "success" }),
          });
        if (path.includes("/status?"))
          return Response.json({
            sha,
            statuses: [
              { context: "legacy", state: "error" },
              { context: "deploy", state: "pending" },
            ],
          });
        if (path.includes("/reviews?"))
          return Response.json(
            second
              ? [{ commit_id: sha, user: { id: 1 }, state: "CHANGES_REQUESTED" }]
              : Array(50).fill({ commit_id: sha, user: { id: 1 }, state: "APPROVED" }),
          );
        return Response.json({
          title: "PR",
          state: "open",
          head: { sha, ref: "x".repeat(180) },
          description: "y".repeat(180),
          user: { login: "z".repeat(180) },
        });
      },
      { preconnect: fetch.preconnect },
    ),
  });
  const card = await read({ orgId: "a", connection: "public", viewer: "u", grantVersion: "1" }, base + "/pull/2");
  expect(card?.description).toContain("CI × 2 · CHANGES_REQUESTED 1 · CI … 1 · CI ✓ 50 · late failure · legacy error");
  expect(card?.description).not.toContain("APPROVED");
});

test("missing review pages and a failing combined status never give the all-clear", async () => {
  const sha = "d".repeat(40);
  const read = publicGitHubReads({
    apiUrl: "https://example.com",
    fetch: Object.assign(
      async (input: Parameters<typeof fetch>[0]) => {
        const path = String(input);
        if (path.includes("check-runs"))
          return Response.json({
            total_count: 1,
            check_runs: [{ head_sha: sha, name: "build", conclusion: "success" }],
          });
        if (path.includes("/status?")) return Response.json({ sha, state: "failure", total_count: 42, statuses: [] });
        if (path.includes("/reviews?")) return new Response(null, { status: 403 });
        return Response.json({ title: "PR", state: "open", head: { sha } });
      },
      { preconnect: fetch.preconnect },
    ),
  });
  const card = await read({ orgId: "a", connection: "public", viewer: "u", grantVersion: "1" }, base + "/pull/3");
  expect(card?.description).toBe("open · ddddddd · ⚠ … · CI ×");
});

test("a webhook discards only the affected workspace's in-flight cards and allows an immediate fresh read", async () => {
  const owner = {};
  const scope = { orgId: "a", connection: "public", viewer: "u", grantVersion: "anonymous" };
  const url = base + "/issues/2";
  const start = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let calls = 0;
  const read = publicGitHubReads(
    {
      apiUrl: "https://example.com",
      fetch: Object.assign(
        async () => {
          const n = ++calls;
          if (n === 1) {
            start.resolve();
            await release.promise;
          }
          return Response.json({ title: `result ${n}` });
        },
        { preconnect: fetch.preconnect },
      ),
    },
    undefined,
    owner,
  );
  const previous = read(scope, url);
  await start.promise;
  const other = read({ ...scope, orgId: "b" }, url);
  invalidateGitHubReads(owner, "a");
  const fresh = read(scope, url);
  release.resolve();
  expect(await previous).toBeNull();
  expect((await other)?.title).toBe("result 2");
  expect((await fresh)?.title).toBe("result 3");
});
