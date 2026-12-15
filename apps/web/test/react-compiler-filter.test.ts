import { expect, test } from "bun:test";
import { shouldRunReactCompiler } from "../vite-react-compiler";

test("includes JSX/TSX modules including Vite query suffixes", () => {
  expect(shouldRunReactCompiler("/repo/apps/web/src/App.tsx", "export function App() { return <div />; }")).toBe(true);
  expect(
    shouldRunReactCompiler(
      "/repo/apps/web/src/routes/org.$orgId.c.$channelId.tsx?tsr-split=component",
      "export function Page() { return <main />; }",
    ),
  ).toBe(true);
  expect(shouldRunReactCompiler("/repo/packages/ui/src/Button.tsx", "export const Button = () => <button />;")).toBe(
    true,
  );
});

test("includes plain .ts/.js modules that define or invoke React hooks or component factories", () => {
  expect(shouldRunReactCompiler("/repo/apps/web/src/hooks/useNow.ts", "export function useNow() { return 1; }")).toBe(
    true,
  );
  expect(
    shouldRunReactCompiler(
      "/repo/packages/client/src/api/queries.ts",
      "import { useQuery } from '@tanstack/react-query'; export const q = () => useQuery({});",
    ),
  ).toBe(true);
  expect(
    shouldRunReactCompiler(
      "/repo/apps/web/src/lib/ctx.ts",
      "import { use } from 'react'; export function read(c) { return use(c); }",
    ),
  ).toBe(true);
  expect(
    shouldRunReactCompiler(
      "/repo/apps/web/src/lib/factory.ts",
      "import { createElement } from 'react'; export const Box = () => createElement('div');",
    ),
  ).toBe(true);
  expect(
    shouldRunReactCompiler(
      "/repo/apps/web/src/lib/wrapped.ts",
      "import { forwardRef, memo } from 'react'; export const M = memo(forwardRef(() => null));",
    ),
  ).toBe(true);
  expect(
    shouldRunReactCompiler("/repo/apps/web/src/lib/opt-in.ts", "'use memo'; export function View() { return null; }"),
  ).toBe(true);
});

test("skips plain non-React .ts modules, node_modules, and pure i18n dictionaries", () => {
  expect(
    shouldRunReactCompiler(
      "/repo/packages/client/src/types.ts",
      "export interface MessageRecord { id: string; memoryLimit: number; }",
    ),
  ).toBe(false);
  expect(
    shouldRunReactCompiler(
      "/repo/packages/i18n/src/en.ts",
      "export default { title: 'Use memo or useState in docs' };",
    ),
  ).toBe(false);
  expect(shouldRunReactCompiler("/repo/node_modules/react/index.js", "export function useState() {}")).toBe(false);
});

test("packages/i18n stays free of React dependencies so excluding it from React Compiler remains safe", async () => {
  const pkg = (await Bun.file(new URL("../../../packages/i18n/package.json", import.meta.url)).json()) as {
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
  };
  const deps = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {})]);
  expect(deps.has("react")).toBe(false);
  expect(deps.has("react-dom")).toBe(false);
});
