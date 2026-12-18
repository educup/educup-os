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
  expect(cardLinks([...links.slice(1), plain], false).links).toEqual([...links.slice(1, 4), plain]);
});
test("task and agent handoff never include query strings or preview contents", () => {
  const href = "https://github.com/Org/rePo/pull/23?secret=none#discussion_r123";
  expect(githubTaskTarget(href)).toMatchObject({ url: "https://github.com/org/repo/pull/23", title: "org/repo#23" });
  expect(githubPrompt(href, "Review")).toBe("Review\nhttps://github.com/Org/rePo/pull/23#discussion_r123");
  expect(githubPrompt("https://github.com/org/repo/issues/12?private=1#access_token=secret", "Look")).toBe(
    "Look\nhttps://github.com/org/repo/issues/12",
  );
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

test("compact PR cards surface failed checks and outstanding reviews before expansion", () => {
  const pr = "https://github.com/org/repo/pull/23";
  expect(githubSummary(pr, "open · aaaaaaa · CI × 2 · CHANGES_REQUESTED 1")?.attentionKey).toBe(
    "common.githubState_failure",
  );
  expect(githubSummary(pr, "draft · aaaaaaa · CHANGES_REQUESTED 1")?.attention).toBe("changes_requested");
  expect(githubSummary(pr, "open · aaaaaaa · CI … 3")?.attention).toBe("pending");
  expect(githubSummary(pr, "open · aaaaaaa · CI ✓ 3")?.attention).toBeNull();
});

import { sameGithubLink } from "../src/lib/github-bookmarks";

test("saving one GitHub reference does not mark siblings, revisions or other messages as saved", () => {
  const saved = { messageId: "m", channelId: "c", threadId: null, savedAt: "2026-08-02T10:33:00.000Z", link: 1 };
  const place = { id: "m", channelId: "c", threadId: null, link: 1 };
  expect(sameGithubLink(saved, place)).toBe(true);
  expect(sameGithubLink(saved, { ...place, link: 2 })).toBe(false);
  expect(sameGithubLink(saved, { ...place, id: "other" })).toBe(false);
  expect(sameGithubLink(saved, { ...place, revision: saved.savedAt })).toBe(false);
});
