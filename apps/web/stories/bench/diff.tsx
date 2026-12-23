import "../../src/styles.css";
import type { ApiClient, Message } from "@agenteschat/client";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { codeSession } from "../../test/code-session-fixture";
import type { FakeState } from "../../test/fake-api";
import { ADA_ID, ENG_ID, NOW, ORG_ID, screen } from "../app";

/**
 * The page of `scripts/ui-bench-sheets.ts`: the real web app, on the stories' fake server, at a code session whose change
 * is one diff of `?lines=3000` lines in `?files=1` files. No seeded folder: everything it shows is made here.
 */

const asked = new URLSearchParams(location.search);
const LINES = Number(asked.get("lines") ?? 3000);
const FILES = Number(asked.get("files") ?? 1);
const at = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

/** A patch of `total` lines in hunks of 50: a line taken out and one put in every five, a long one every seventeen. */
function patch(path: string, total: number) {
  const out = [`--- a/${path}`, `+++ b/${path}`];
  for (let line = 1, left = total; left > 0; ) {
    const size = Math.min(50, left);
    out.push(`@@ -${line},${size} +${line},${size} @@ function part${line}()`);
    for (let i = 0; i < size; i++) {
      const mark = i % 5 === 1 ? "-" : i % 5 === 2 ? "+" : " ";
      const why =
        i % 17 === 0 ? " // a comment long enough to wrap, which says why this line is here and what needs it" : "";
      out.push(`${mark}  const value${line + i} = await store.read(${i}, { fresh: true, limit: ${i * 7} });${why}`);
    }
    line += size + 20;
    left -= size;
  }
  return out.join("\n");
}

const paths = Array.from({ length: FILES }, (_, i) => `src/area${i % 9}/part-${i}.ts`);
const files = paths.map((path) => ({ path, patch: patch(path, Math.round(LINES / FILES)), added: 600, removed: 600 }));
const session = codeSession({
  id: "s-bench",
  channelId: ENG_ID,
  rootId: "root-1",
  title: "A large change",
  stat: { files: FILES, added: 600, removed: 600, at: at(1) },
});
const said = (id: string, author: Message["author"], more: Partial<Message> = {}): Message => ({
  id,
  channelId: ENG_ID,
  threadId: null,
  author,
  body: "Read the store afresh everywhere.",
  mentionedAgentIds: [],
  agentRunId: null,
  createdAt: at(120),
  ...more,
});

const story = screen(`/org/${ORG_ID}/code/s-bench`, {
  state: (state: FakeState) => {
    state.codeWork = true;
    // Read already, as on any visit but the first: the beta notice would stand over the page.
    localStorage.setItem("code:betaSeen", "1");
    state.messages.push(
      said("root-1", { type: "person", id: "u-walter" }),
      said("reply-1", { type: "agent", id: ADA_ID }, { threadId: "root-1", createdAt: at(118) }),
    );
    return state;
  },
  prepare: (api: ApiClient) => {
    const base = { branch: "main", sha: "abcdef1" };
    api.code.list = async () => [session];
    api.code.get = async () => session;
    api.code.start = async () => ({ agents: [{ agentId: ADA_ID, repos: ["acme/recipes"], any: false }] });
    api.code.diff = async () => ({ scope: "base", base, files, added: 600, removed: 600, truncated: false });
    api.code.gitLog = async () => ({
      branch: session.branch,
      base,
      changes: [],
      changesMore: false,
      commits: [],
      more: false,
    });
    api.code.files = async () => ({ paths, truncated: false, changes: [] });
  },
});

const clock = Date;
const [load] = story.loaders as ((context: unknown) => Promise<Record<string, unknown>>)[];
const loaded = await load?.({ globals: { locale: "en", theme: "light" } });
// The stories hold the clock at the fake workspace's own now, for pictures: a page being timed has it running.
const ahead = NOW.getTime() - clock.now();
globalThis.Date = class extends clock {
  constructor(...given: unknown[]) {
    // @ts-expect-error: Date's overloads, forwarded as given.
    super(...(given.length ? given : [clock.now() + ahead]));
  }
  static override now() {
    return clock.now() + ahead;
  }
} as DateConstructor;
const root = document.getElementById("root");
if (root) createRoot(root).render((story.render as (args: object, context: unknown) => ReactNode)({}, { loaded }));
