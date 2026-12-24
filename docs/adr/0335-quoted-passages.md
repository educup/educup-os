# 0335. Quoted passages lead to the words they quote

- Status: Accepted
- Date: 2026-12-24
- Changes: the composer's part of "Quote" in ADR 0199
- Code: `packages/client/src/lib/quotes.ts`, `passage.ts`, `passage-aim.ts`, `apps/web/src/chat/PassageQuote.tsx`,
  `apps/web/src/chat/passage-light.ts`, `apps/mobile/src/features/chat/PassageQuote.tsx`, `passage-lit.ts`

## Context

"Quote" on selected words wrote Markdown `> ` lines at the caret. They could be edited by accident, and once sent they
were a plain blockquote: nothing said whose words they were, and nothing led back to them, though the message already
carried where each came from (`meta.quotes`).

## Decision

1. **A passage waits over the composer as a card**, never in the draft's words. The cards belong to the draft: kept while
   the app runs, per person and conversation, and gone once sent.
2. **What is sent doesn't change.** The passages go before the words as `> ` lines, with `meta.quotes` and their `line`.
   Agents, notifications, search, GitHub comments and older apps read the same message, and messages already sent gain
   the new look.
3. **A blockquote is a passage only when it is exactly one of `meta.quotes`** at its line. One typed by hand, or one the
   person went on writing in, stays a plain blockquote.
4. **A press goes the way a reply's quote goes**, then lights the words. The passage is aimed at before going
   (`aimPassage`) and taken where the message lands (`takeAim`), so a thread, a page read from the server and a message
   on screen need no parameter of their own.
5. **The words are matched as drawn**, not as written in Markdown: spaces, breaks and formatting don't count, then only
   letters and digits do. The first place wins, whole words before a part of one. Not found, the whole message lights.
6. **Lighting only paints.** The web uses the CSS Custom Highlight API, with plates over the lines where an engine has
   none. The phone gives the words a background. Nothing changes size, and reduced motion drops the fade.
7. **An edit keeps each passage's line** (`rebaseQuotedPassages`). One taken out keeps its source with no line, so
   deleting the original still clears the earlier versions that quoted it.

## Consequences

- An original that can't be read any more says nothing: its quote stops being a press.
- A passage inside a block of code or a table lights the whole message on the phone.
- A voice message sends the passages in its text, with no source: its route takes none.
