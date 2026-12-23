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

## Addendum (2026-12-23): a video's stills

A video's tile in a conversation and its card in the Drive read the video itself for one frame and its length. Chromium takes some 2 MB of a video it is asked one frame of, so a conversation with five videos read 7 to 10 MB that nobody played.

1. **Two small pictures are kept beside a video:** its first frame, which the tile shows (`start`), and one a fifth of the way in, two seconds at most, which the Drive's card shows (`cover`). They are WebP files of at most 960 px named after the version's own stored file (`besideKeys`), as a transcript is: they are deleted with it, erased with the workspace, and moved with it to another storage. They count toward no storage limit.
2. **A browser draws them, never the server,** which runs no video decoder. The web app sends them with the upload (the form's `stills`, prepared for at most a second and a half); a video without them (an older one, one sent from the phone, by an agent or from a browser that doesn't draw them) gets each from the first browser that had to read it (`PUT …/artifacts/{id}/stills`). Only Chromium draws them today. Each is kept once: a later one changes nothing.
3. **Who may give one is who may read the file,** as with an audio file's wave: it only draws. A person who reads someone else's video could therefore send another picture of the same shape. The server refuses anything that isn't a JPEG, PNG or WebP of at most 700,000 base64 characters and 9 million pixels, in the video's own proportions within 5%, and draws it again, so nothing but its pixels stays.
4. **Who may see one is who may read the file,** asked each time with the page's other pictures (`storedFilesOfArtifacts`); the answer is private to the browser and kept for good, as a thumbnail's is.
5. **The version's row says what there is** in the JSON an audio file keeps its wave in (`artifact_versions.wave`): the length, which stills are kept, and the video's codec as browsers name it, read from the file's header. A browser that says it can't play that codec goes on as before, so its tile still turns into a file's.
6. **The video is read when someone is about to play it:** a mouse over the tile, the keys' focus, a press, a seek, or a viewer handing its moment back.
7. **A finger gives no notice,** so on a touch screen the page reads ahead what each video on it needs to start (`apps/web/src/lib/video-head.ts`): about 0.45 seconds of it by its own rate (128 to 512 KB) and its header, into the browser's own cache. It begins once nothing has loaded for a second, takes one video at a time, and stops when the tile leaves the screen or is pressed. Never on a connection that asks to save data or isn't a fast one, nor in a browser that doesn't say (only Chromium does, and only its player is known to play from what was read). A 5 Mbit/s clip costs 296 KB, and its press shows a moving frame in 0.48 s instead of 0.9 at 10 Mbit/s and 90 ms.

## Addendum (2026-12-23): the reads of one moment

Opening a conversation still asked for about 20 things one by one: its messages, six lists for the header and the side panel, what a reconnect may have missed, a preview for each link and a receipt for each group of messages. Now:

1. **Reads asked in the same moment go out as one boot** (`packages/client/src/api/join-reads.ts`, on in the web and the phone). Each is still its own read for the screen that asked: the boot names it as a part, the part is answered by its route with that route's own access check, and a part that is missing or broken is asked by its own route. The page of messages always goes alone, so nothing holds it back. A server that doesn't know the boot, or a part of it, is asked the old way.
2. **The links of a screen are asked together** (`POST …/link-previews`, up to 50). Each link passes the same checks and the same rate limit as `GET …/link-preview`. A preview not ready within 300 ms comes back empty and that link is asked alone.
3. **A conversation the server says was quiet isn't read twice.** The confirmation of a channel's subscription says when nothing has happened there for 60 seconds (`quiet`, `channel-quiet.ts`), so a page asked for within that time has missed nothing.
4. **After a sleep the reconnect reads.** A page shown again whose socket was found dead reads only what was said; the runs and the thread lists come with the new socket, or after three seconds without one.

## Addendum (2026-12-23): a distant line that loses packets

Measured at 300 ms of round trip, 3 Mbit/s and 2 % of packets lost each way, over HTTP/2 (`scripts/far-network.sh`, `scripts/ui-bench-far.ts`).

1. **The conversation an address opens is drawn from the browser's own copy, with the lists.** The saved lists were read from the disk first and the saved conversations after, so the one being opened always looked for its copy too early, found none and waited for the server.
2. **What the page asked for early is used however long the app's files take** (two minutes, it was ten seconds). Answers older than ten seconds may miss what happened since: once the live connection opens, what is on screen is read again.
3. **A list counts as read while its channel was quiet by when it was asked for, never by when it landed or changed.** A phone freezes a read as it sleeps, and it lands hours later looking new.
4. **After a sleep, the lists that read as a tab is looked at leave it to the reconnect** (`readsBackToTab`), or read after three seconds without one, and a conversation is marked read once.
5. **The checks of a screen's links share their reads** (`previewScope`), for that one request. The rule for each link is `mayPreviewLink`'s own.

## Addendum (2026-12-23): nothing lost and nothing twice

1. **A message is kept from the moment it is sent until the server answers** (`outbox.sending`), not only once it failed: a reload, or a phone closing the app, sends it again under the same `clientId`, which the server writes once for seven days. On the web it is kept in the browser and not only in its tab (`apps/web/src/lib/outbox-store.ts`): a tab holds a lock while something of its waits, and the next page of the same person takes in what a closed tab left. Signing out forgets it.
2. **What is written after a message that waits goes after it.**
3. **An upload has an id of the app's choosing** (`POST …/artifacts/files`, `id`). Without an answer it is sent again by itself (`uploadUntilAnswered`), and the server answers a second one with the file it already has. Someone else's id is refused.
4. **A file the server refused stays in the box** when the message goes without it, and the browser asks before closing a page with a file or a recording on its way.
5. **A draft follows what another tab of the same conversation sends or types**, unless this one was typed in since.

## Addendum (2026-12-23): short parts for a large workspace

In a workspace of 400 channels, 200 agents, 300 people and 500 wiki pages the first screen was 1.6 MB, and most of its cost to the server was building lists of which the screen shows little. An app can now ask for less:

1. **`wikiTitles`** (`GET …/wiki/pages?fields=titles`): each page's `slug`, `title`, `folder` and `tags`. A `[[link]]`, the composer's suggestions, "Save to the wiki" and the command menu read nothing else. The wiki's own screens read the whole list, `wikiPages`, and the web's first HTML asks for it only at their addresses. Same pages, same order, same access rule (`listedPages`).
2. **`threadLines` and `archivedThreadLines`** (`GET …/channels/{channelId}/threads?…&participants=faces`): each thread's first four `participants` (`THREAD_FACES`). A thread's line shows three faces at most, and may leave out the reader or the agent at work. No count goes with them, because no line says how many there are. The Threads page does, and names them all to a screen reader, so its route (`GET …/threads`) still sends everyone.
3. **`people=0`**, on `GET …/channels` and on the boot: the channels without `personIds` and `personCount`. Only the phone draws a channel by its people, and finding them took half of the list's query. The server's own readers of the list no longer ask for them either.

**Older apps get what they got.** The parts `threads`, `archivedThreads` and `wikiPages`, and every route without the new parameter, answer to the byte as before. A newer app on an older server gets the whole lists, which hold what it needs: a parameter that server doesn't know is ignored, and a part it doesn't know is read by its route.

**Not done: a version of each list, and "nothing changed" for an answer.** A list can be versioned exactly without building it only when all of it comes from a few rows (the wiki's titles, the members, the roles), and those are the cheap ones: a version would save about 1 ms of CPU each. The dear ones change with every message (channels, direct conversations, threads), or hold what isn't in their rows (an agent's spend this month, its computer's state, its account's limits), where a version that misses one source would show something old as if it were new. The browser's own cache (`ETag`) isn't used: it would keep private lists on the disk after a sign-out.

## Addendum (2026-12-23, proposed): the page this browser kept

Coming back to the app far from the server, the 5 KB page is the longest wait left: a new connection and its keys take three or four round trips before anything else can be asked, while the app's files and the last conversations are already in the browser. With no network there is no page at all.

Measured at 300 ms, 3 Mbit/s and 2 % lost each way, 14 openings each: the last conversation shows at 2.2 s with the kept page and at 2.7 s without it. With no network it shows at 1.4 s, and without it nothing does. The first opening after the switch only sets it up.

1. **The service worker answers for the app's page, and only for it** (`/` and `/org/…`, navigations by `GET`). The server is always asked first. Half a second without its answer, or none, opens the page this browser kept from its last visit; the server's answer then replaces the kept one, and an app opened from an older page says so and moves on as any tab open across a deploy does (`checkAppVersion`).
2. **Off unless the server says so** (`KEEP_PAGE=on`). The server puts the switch at the top of `/sw.js` and marks its page with `x-agentes-keep-page`. Off, that file has no fetch handler, as before this addendum, and the app registers no worker for it.
3. **How it is switched off for everyone.** Browsers ask for `/sw.js` again at each opening. With `KEEP_PAGE` off they get the worker without the handler, which takes over at once and deletes the kept page; and a page that comes without the mark deletes it even before. A browser that doesn't reach the server keeps what it has until it does.
4. **When a deploy deleted the files the kept page names,** its first file fails, the page loads itself again, and a page asked for again always comes from the server, however long it takes. Nothing loops: the second page is the server's.
5. **What the switch doesn't reach at once** is a worker that takes an opening and never answers it. Chrome had the new worker within a second, but gave up on the old one only after five minutes, and the opening after that one met it again: such a worker can keep a person out of the app for minutes at a time, opening after opening. Whether closing the browser ends it was not tried. The handler here can't wait: it ends with the kept page after half a second, or with the server's answer when it has none.
6. **Safari** deletes a site's service workers and what they keep after seven days of use of Safari without the person touching that site, and an app on the Home Screen counts its own days ([WebKit](https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/)). There the app opens as it does without a worker. It has had navigation preload, which this uses, since 15.4 ([WebKit](https://webkit.org/blog/12445/new-webkit-features-in-safari-15-4/)).

`scripts/page-worker.test.ts` runs points 1, 3 and 4 in Chrome, and a worker shipped broken.
