# 0330. The whole first screen in one read

- Status: Accepted
- Date: 2026-12-23
- Code: `apps/server/src/routes/app/boot.ts` (`BOOT_PARTS`, `partRoute`), `context.ts` (`passesReads`, `letsReadsPass`); test `apps/server/test/boot.test.ts`

This adds to ADR 0268 (`GET …/boot`).

## Context

`boot` answered 13 lists, and the web app asked for about 35 more things as it opened: other lists of the sidebar, the account, the server, and the ten reads of the conversation on screen. With 90 ms per round trip and a browser's few connections, that is seconds. Each part of `boot` also went through the whole HTTP app again (matching, middlewares, validation, an answer written out, read back and written out again).

## Decision

1. **`boot` has a part for every read of the web app's first screen.** `parts` names the ones wanted. Without it the answer is the 13 of ADR 0268, so an app installed before this gets what it knows. `channelId` is the conversation on screen, a channel or a DM, for the parts that are one's (left out without it). `personal=1` makes `agents` and `formerAgents` what their routes answer with `personal=1`.
2. **A part is answered by its own route's handler**, taken from the app's own list of routes, with the person `boot` already knows and the query as the route's own schema reads it. What a request goes through before its handler ran once, for `boot`. The handler's body goes into the answer as it is.
3. **Nothing that guards a route is skipped.** `partRoute` looks at everything that matches the part's path. A middleware it doesn't know to let reads pass (`letsReadsPass`) sends the part through the whole app, as before.
4. **A part fails alone**, with the status and body its route answers. An unexpected failure is logged with the part's own route.
5. **What several parts read is read once** (`oneRead`, `onceInRead`, `packages/engine/src/one-read.ts`): the members, the budgets, the person's sidebar row, the installation's owner. It lasts as long as the request and is no other's.

## How an app uses it

`GET /api/app/organizations/{orgId}/boot?personal=1&channelId={id}&parts=…`, each part `{ status, body }`. `body` is the route's JSON: a key takes what its own `queryFn` makes of it. All under `keys` of `packages/client/src/api/keys.ts` unless said.

| Part | Query key | What the key holds |
| --- | --- | --- |
| `channels`, `dms`, `members`, `approvals` | `channels`, `dms`, `members`, `approvals` | `body.<part>` |
| `agents`, `formerAgents` | `agents`, `formerAgents` | `body.agents` (with `personal=1`) |
| `agentStatus` | `agentStatus` | `body.agents` |
| `working` | `working` | `body.runs` |
| `roles`, `notificationCount`, `machineOutages` | the same names | `body` |
| `unreadThreads` | `unreadThreads` | `unreadThreadsOf(body)` |
| `sidebarView` | `sidebarView` | `body.view` |
| `agentGroups` | `agentGroups` | `body.groups` |
| `aiStatus`, `overview`, `settings`, `waiting` | the same names | `body` |
| `archivedChannels` | `archivedChannels` | `body.channels` |
| `callsAvailable` | `callKeys.available(orgId)` (`calls/queries.ts`) | `body` |
| `computerSetup` | `computerSetup` | `newerSetup(what the key holds, body)` |
| `invitations` | `allInvitations` | `body.invitations` |
| `machines`, `people` | `machines`, `people` | `body.<part>` |
| `sidebarItems` | `sidebarItems` | `body.items` |
| `sidebarOrder`, `sidebarTools` | `[...sidebarOrder(orgId), mode]`, `[...sidebarToolOrder(orgId), mode]`, `mode` being `personal` or `team` | `body.order` |
| `unreadTasks` | `unreadTasks` | `body.tasks` |
| `waitingNotifications` | `notificationList(orgId, "waiting")` | `{ pages: [body], pageParams: [""] }` |
| `wikiPages` | `wikiTree` | `body.pages` |
| `me`, `authConfig`, `models` | `me`, `authConfig`, `models` | `body` |
| `webPush` | `webPushKey` | `body.publicKey`, `null` on a 404 |
| `speechKey` | `speechKey` | `body`, `null` on a 404 |
| `messages` | `messages(orgId, channelId)` | `body.messages`, merged as `messagesQuery` does (`withLocalCopies`), after `steerStore.seed(channelId, body.messages)` and `seedCards(qc, orgId, body.cards)` |
| `threads`, `archivedThreads` | `channelThreads(orgId, channelId, "all")`, `(…, "archived")` | `body` |
| `channelMembers` | `channelMembers(orgId, channelId)` | `body.members` |
| `consultations`, `followUps`, `pins` | the same names, `(orgId, channelId)` | `body.<part>` |
| `talkAsks` | `talkAsks(orgId, channelId)` | `body.asks` |
| `channelFiles` | `artifactList(orgId, { channelId, limit: 5, counts: false })` | `{ pages: [body], pageParams: [""] }` |
| `channelWorking` | none: what `api.agents.activeRuns` returns | `body`, after what `activeRuns` does with it (`steerStore.reconcile`, `consultSeeds.publish`) |

- None of these is asked on its own while a boot that names it is on its way (`unlessBooting`, and the same for a list with nothing kept yet), nor for as long after it as the key's own `staleTime`. `prefetchShell` and `prefetchConversation` become this one read on a first opening. From then on each route refreshes its own part, as now.
- A part with any other status (a 403 for a member who may not invite, say) is an answer, and its key's own read would get the same: it isn't worth asking again at once.
- `boot` answers when its slowest part has. An app that would rather draw the conversation sooner asks for two side by side: the conversation's parts, and the rest.
- Without the parts it asked for in the answer, the server is older than this: each missing one is read by its own route, and `messages` too. An older server refuses a `parts` over 400 characters (400), so a 400 means the same.
- Switching workspace: `me`, `authConfig`, `models`, `webPush` and `speechKey` are the server's or the person's and needn't be asked again.

## Consequences

- The first opening is one request, or two, where it was about 48.
- A new read of the first screen gets a line in `BOOT_PARTS` with its route's path, and nothing else.

## Addendum (2026-12-23): a page of files

A page that shows files asked for each of them on its own: the Drive's grid read every file's details, then the whole photo behind each card, and each small picture of a page checked its reader's access by itself. Now:

1. **The list says what each uploaded file is.** `GET …/artifacts` gives an uploaded file's name, type, size and a picture's own size (`file`), as a message's card has them. A picture's, a video's, a PDF's or a page's card is drawn from these with no request for its details, and a picture always from the server's small copy (`…/thumb`).
2. **One check for the pictures asked together.** The thumbnails one person asks for in one workspace at about the same time are checked in one read (`together` in `apps/server/src/http/together.ts`, `storedFilesOfArtifacts`), by the same rules as one alone. A question that comes while a read is under way waits for the next read. No answer is kept after it is given, so an access that was lost is refused at the very next ask, as before.
3. **Small copies are made as the photo arrives,** at 960 and 480 px from one decode (`thumbnailAhead`), and kept in the process's memory up to 32 MB. Nothing is stored: a restart makes them again on their first view.
4. **A PDF's cover reads its first page alone** (`firstPageParts`): the file's start and end at once, and the page tree cut to one page before pdf.js reads it, because pdf.js otherwise looks for the last page first and, in a file whose pages are one flat list, reads every page's object on the way.
