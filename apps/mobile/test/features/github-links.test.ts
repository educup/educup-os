import { expect, test } from "bun:test";
import { messageLinks } from "../../src/features/chat/github-links";

const web = "https://example.org/article";
const issue = "https://github.com/educup/demo/issues/42";
const pull = "https://github.com/educup/demo/pull/12";

test("a covered phone screen drops GitHub readers without disturbing ordinary previews", () => {
  const links = [issue, web, pull];
  expect(messageLinks(links, true, false).cards).toEqual([{ href: web, link: 0 }]);
  expect(messageLinks(links, true, true).cards).toEqual([
    { href: issue, link: 1 },
    { href: web, link: 0 },
    { href: pull, link: 2 },
  ]);
});

test("an expanded GitHub group leaves neither readers nor a toggle behind on blur", () => {
  const links = [issue, pull, `${issue}0`, `${pull}0`];
  expect(messageLinks(links, false, true).cards).toHaveLength(3);
  expect(messageLinks(links, true, true).cards).toHaveLength(4);
  expect(messageLinks(links, true, false)).toEqual({ cards: [], grouped: false, compact: true });
});
