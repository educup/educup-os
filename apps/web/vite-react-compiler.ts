import babel, { defineRolldownBabelPreset, type RolldownBabelPreset } from "@rolldown/plugin-babel";
import { reactCompilerPreset } from "@vitejs/plugin-react";
import type { PluginOption } from "vite";

/** Modules that never contain React components or hooks (third-party code and pure locale dictionaries). */
export const REACT_COMPILER_EXCLUDE = [
  /[/\\]node_modules[/\\]/,
  /^\0rolldown\/runtime\.js$/,
  /[/\\]packages[/\\]i18n[/\\]/,
];

/** Matches JSX/TSX modules (with optional Vite query suffixes such as `?tsr-split`). */
export const REACT_COMPILER_JSX_ID = /\.[jt]sx(?:$|\?)/;

/** Matches plain JS/TS modules (with optional Vite query suffixes). */
export const REACT_COMPILER_SCRIPT_ID = /\.(?:[jt]s|[cm][jt]s)(?:$|\?)/;

/**
 * Matches plain `.ts`/`.js` files that may define or call a React hook (`useX`, React 19 `use(...)`), wrap a
 * component (`forwardRef`, `memo`), construct elements (`createElement`), or opt in via `"use memo"`.
 *
 * The default `reactCompilerPreset()` code filter matches any capitalized identifier (`\b[A-Z]`), which sends
 * hundreds of non-React utility, schema and client modules through Babel without transforming them.
 */
export const REACT_COMPILER_SCRIPT_CODE =
  /\b(?:use[A-Z0-9]\w*|forwardRef|memo|createElement)\b|\buse\s*\(|['"]use memo['"]/;

/**
 * Returns whether a module should pass through Babel + React Compiler.
 * Exported for unit tests so hooks in `.ts` files and components in `.tsx` files are never accidentally skipped.
 */
export function shouldRunReactCompiler(id: string, code: string): boolean {
  if (REACT_COMPILER_EXCLUDE.some((pattern) => pattern.test(id))) return false;
  if (REACT_COMPILER_JSX_ID.test(id)) return true;
  if (REACT_COMPILER_SCRIPT_ID.test(id)) return REACT_COMPILER_SCRIPT_CODE.test(code);
  return false;
}

/**
 * Scoped React Compiler plugins: one Rolldown hook for `.tsx`/`.jsx` files and a second for `.ts`/`.js` files
 * matching `REACT_COMPILER_SCRIPT_CODE`, so Rolldown filters non-React scripts natively in Rust without invoking JS.
 */
export function scopedReactCompiler(): PluginOption[] {
  const base = reactCompilerPreset();
  const jsxPreset: RolldownBabelPreset = defineRolldownBabelPreset({
    ...base,
    rolldown: {
      ...base.rolldown,
      filter: {
        ...base.rolldown.filter,
        id: REACT_COMPILER_JSX_ID,
      },
    },
  });
  const scriptPreset: RolldownBabelPreset = defineRolldownBabelPreset({
    ...base,
    rolldown: {
      ...base.rolldown,
      filter: {
        ...base.rolldown.filter,
        id: REACT_COMPILER_SCRIPT_ID,
        code: REACT_COMPILER_SCRIPT_CODE,
      },
    },
  });
  return [
    babel({
      include: REACT_COMPILER_JSX_ID,
      exclude: REACT_COMPILER_EXCLUDE,
      presets: [jsxPreset],
    }),
    babel({
      include: REACT_COMPILER_SCRIPT_ID,
      exclude: REACT_COMPILER_EXCLUDE,
      presets: [scriptPreset],
    }),
  ];
}
