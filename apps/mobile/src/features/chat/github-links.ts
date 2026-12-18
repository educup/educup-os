import { cardLinks } from "@agenteschat/client/lib/github-draft";
import { githubRef } from "@agenteschat/live/github";

/** A covered screen is no longer a reader. Drop its GitHub components, including private
 * previews and open actions. Only GitHub links count toward a bookmark's ordinal. */
export function messageLinks(all: string[], expanded: boolean, focused: boolean) {
  const { links, compact, grouped } = cardLinks(all, expanded);
  let ordinal = 0;
  const cards = [];
  for (const href of links) {
    const link = githubRef(href) ? ++ordinal : 0;
    if (!link || focused) cards.push({ href, link });
  }
  return { cards, compact, grouped: focused && grouped };
}
