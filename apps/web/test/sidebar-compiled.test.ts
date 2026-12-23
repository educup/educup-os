import { expect, test } from "bun:test";
import { join } from "node:path";
// @ts-expect-error: @babel/core ships no types (the build's React compiler brings it), and the parse is walked untyped
import { transformAsync } from "@babel/core";
import compiler from "babel-plugin-react-compiler";

/**
 * The sidebar draws whenever a list moves, and what isn't a row (its tools, its menus, its headers) stays still then
 * because the build memoizes it (React Compiler). The compiler leaves a component it can't read as written, without a
 * word: a default parameter was enough to lose the whole sidebar.
 */
async function memoizedIn(file: string) {
  const filename = join(import.meta.dir, "../src", file);
  const memoized = new Set<string>();
  await transformAsync(await Bun.file(filename).text(), {
    filename,
    configFile: false,
    babelrc: false,
    parserOpts: { plugins: ["typescript", "jsx"] },
    plugins: [
      [
        compiler,
        {
          panicThreshold: "none",
          logger: {
            logEvent: (_file: string | null, event: { kind: string; fnName?: string | null }) => {
              if (event.kind === "CompileSuccess" && event.fnName) memoized.add(event.fnName);
            },
          },
        },
      ],
    ],
  });
  return memoized;
}

test("the build memoizes the sidebar and every one of its rows", async () => {
  const memoized = await memoizedIn("components/Sidebar.tsx");
  const parts = ["Sidebar", "useChannelSections", "SidebarChannels", "SidebarSection", "AccountMenu", "WorkspaceMenu"];
  const rows = ["ChannelRow", "AlertChannelRow", "AgentRow", "AgentRowBody", "PersonRow", "RightHandRow"];
  expect([...parts, ...rows].filter((name) => !memoized.has(name))).toEqual([]);
});

test("and a conversation's row, with its tools", async () => {
  expect(await memoizedIn("pages/ChannelPage.tsx")).toContain("MessageRow");
  expect(await memoizedIn("components/RowTools.tsx")).toContain("RowTools");
});
