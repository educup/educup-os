import { expect, test } from "bun:test";
import { previewLinks } from "../src/lib/preview-links";

test("classify before limiting and preserve ranges and Markdown destinations", () => {
  const base = "https://github.com/example/demo";
  const words = [
    "https://a.example.com",
    "https://b.example.com",
    "https://c.example.com",
    "https://d.example.com",
    `[a](${base}/issues/1)`,
    base + "/issues/1?utm_source=test",
    base + "/blob/main/a#L2",
    base + "/blob/main/a#L3",
    base + "/pull/2",
    "`" + base + "/issues/3`",
  ].join(" ");
  expect(previewLinks(words)).toHaveLength(6);
  expect(previewLinks(words, [], true).slice(3)).toEqual([
    base + "/issues/1",
    base + "/blob/main/a#L2",
    base + "/blob/main/a#L3",
    base + "/pull/2",
  ]);
  expect(
    previewLinks(Array.from({ length: 100 }, (_, i) => base + "/issues/" + (i + 1)).join(" "), [], true),
  ).toHaveLength(32);
});

import { cardLinks, draftReferences, githubPrompt, githubSummary, githubTaskTarget } from "../src/lib/github-draft";

test("card density counts only GitHub resources and deferred rows retain repository order", () => {
  const base = "https://github.com/example/demo";
  const other = "https://github.com/other/demo";
  const plain = "https://example.com";
  const links = previewLinks(
    [plain, base + "/issues/1", other + "/issues/2", base + "/issues/3", other + "/pull/4"].join(" "),
    [],
    true,
  );
  expect(cardLinks([plain, base], false).compact).toBe(false);
  expect(cardLinks(links.slice(0, 3), false).compact).toBe(true);
  expect(cardLinks(links, false)).toEqual({
    compact: true,
    grouped: true,
    links: [plain, base + "/issues/1", base + "/issues/3", other + "/issues/2"],
  });
  expect(cardLinks(links, true).links).toEqual(links);
});
test("task and agent handoff never include query strings or preview contents", () => {
  const href = "https://github.com/Org/rePo/pull/23?secret=none#discussion_r123";
  expect(githubTaskTarget(href)).toMatchObject({ url: "https://github.com/org/repo/pull/23", title: "org/repo#23" });
  expect(githubPrompt(href, "Review")).toBe("Review\nhttps://github.com/Org/rePo/pull/23#discussion_r123");
  expect(githubTaskTarget("https://github.com.example.com/Org/rePo/pull/23")).toBeNull();
  expect(githubTaskTarget("https://github.com/Org/rePo/blob/main/foo.js")).toBeNull();
  expect(githubSummary(href, "merged · author")?.state).toBe("");
  expect(githubSummary("https://github.com/org/repo/pull/23", "merged · author")).toMatchObject({
    state: "merged",
    stateKey: "common.githubState_merged",
  });
  expect(githubSummary(href, null)?.state).toBe("");
  expect(draftReferences("See [review](" + href + ")").map((r) => r.url)).toEqual([href]);
});
