/**
 * Two reads the build changes in silence (React Compiler), found in the source: the other tests run it as written.
 *
 * `clockReads`: a component or a hook that reads the clock as it draws, by name or through what it calls, without the
 * time being named. The build keeps the answer of such a call for as long as what it was given is the same.
 *
 * `movedReads`: `const was = held`, where `held` is a variable of a module that is given other values. The build puts
 * `held` wherever `was` stood, and there it is read later, once it may hold something else.
 */
import { dirname, join, normalize, relative } from "node:path";
// @ts-expect-error: @babel/core ships no types (the build's React compiler brings it), and the parse is walked untyped
import { parseSync, traverse } from "@babel/core";
import { Glob } from "bun";

const ROOT = join(import.meta.dir, "../../..");
const FOLDERS = ["apps/web", "packages/client", "packages/ui", "packages/tokens", "packages/live"];

// biome-ignore lint/suspicious/noExplicitAny: Babel's paths, untyped here
type Path = any;

export interface ClockRead {
  /** From the repository's root. */
  file: string;
  line: number;
  /** The component or hook that draws with it. */
  inside: string;
  /** What it calls: a function's name, or `new Date()` and `Date.now()` themselves. */
  call: string;
}

const nameOf = (fn: Path): string | null =>
  fn.node.id?.name ??
  (fn.parent.type === "VariableDeclarator"
    ? fn.parent.id.name
    : fn.parentPath?.isCallExpression() && fn.parentPath.parent.type === "VariableDeclarator"
      ? fn.parentPath.parent.id.name
      : null);
const DRAWS = /^(?:use[A-Z]|[A-Z])/;
/** Called at once, with what draws: a list's own functions and a memo's. */
const AT_ONCE = /^(?:map|filter|some|every|find|findIndex|findLast|flatMap|sort|toSorted|reduce|forEach|from|useMemo)$/;
const calledAtOnce = (fn: Path) => {
  const call = fn.parentPath;
  if (!call?.isCallExpression()) return false;
  if (call.node.callee === fn.node) return true;
  return AT_ONCE.test(call.node.callee.property?.name ?? call.node.callee.name ?? "");
};
/** The function this runs in as it is called, past the ones called at once inside it. */
const runsIn = (path: Path): Path | null => {
  let fn = path.getFunctionParent();
  while (fn && calledAtOnce(fn)) fn = fn.getFunctionParent();
  return fn;
};
/** The time given among a call's options (`{ now }`). */
const namesTime = (call: Path) =>
  call.node.arguments.some(
    (a: Path) =>
      a.type === "ObjectExpression" && a.properties.some((p: Path) => p.key?.name === "now" || p.key?.name === "nowMs"),
  );
const isClock = (path: Path) =>
  !path.scope.getBinding("Date") &&
  ((path.isNewExpression() && path.node.callee.name === "Date" && path.node.arguments.length === 0) ||
    (path.isCallExpression() &&
      path.node.callee.type === "MemberExpression" &&
      path.node.callee.object.name === "Date" &&
      path.node.callee.property.name === "now"));

/** They read the clock for what doesn't move with it. */
const NOT_THE_TIME = new Set([
  // Which time zone it is here, to keep a format by.
  "packages/client/src/lib/format.ts#dateFormat",
  // A zone's name.
  "packages/client/src/lib/routines.ts#timezoneName",
  // An error, told as it comes.
  "packages/client/src/lib/errors.ts#knownErrorText",
]);

/** The web's own code and the packages' it is built with, parsed once. */
async function readSources() {
  const files = new Map<string, Path>();
  /** The functions at the top of each file, and its variables that are given other values. */
  const functions = new Map<string, Set<string>>();
  const variables = new Map<string, Set<string>>();
  for (const folder of FOLDERS)
    for await (const name of new Glob("src/**/*.{ts,tsx}").scan(join(ROOT, folder))) {
      if (name.endsWith(".d.ts")) continue;
      const filename = join(ROOT, folder, name);
      const file = relative(ROOT, filename);
      const ast = parseSync(await Bun.file(filename).text(), {
        filename,
        configFile: false,
        babelrc: false,
        parserOpts: { plugins: name.endsWith("x") ? ["typescript", "jsx"] : ["typescript"] },
      });
      files.set(file, ast);
      traverse(ast, {
        Program(path: Path) {
          const bindings = Object.entries<Path>(path.scope.bindings);
          const isFunction = (b: Path) =>
            b.path.isFunctionDeclaration() || /Function/.test(b.path.node.init?.type ?? "");
          functions.set(file, new Set(bindings.filter(([, b]) => isFunction(b)).map(([n]) => n)));
          variables.set(
            file,
            new Set(bindings.filter(([, b]) => b.kind === "let" && b.constantViolations.length).map(([n]) => n)),
          );
          path.skip();
        },
      });
    }
  const has = (path: string) =>
    [path, `${path}.ts`, `${path}.tsx`, `${path}/index.ts`, `${path}/index.tsx`].find((p) => files.has(p));
  /** Where what `source` gives `file` as `name` is made (`file#name`), looked for among `own`. */
  const madeIn = (own: ReadonlyMap<string, ReadonlySet<string>>, file: string, source: string, name: string) => {
    const [, pack = "", inside] = source.match(/^@agenteschat\/([\w-]+)(?:\/(.+))?$/) ?? [];
    const from = source.startsWith(".")
      ? has(normalize(join(dirname(file), source)))
      : source.startsWith("@/")
        ? has(`apps/web/src/${source.slice(2)}`)
        : pack
          ? has(`packages/${pack}/src/${inside ?? "index"}`)
          : undefined;
    if (from && own.get(from)?.has(name)) return `${from}#${name}`;
    // Handed on by an index: made in the same package, under the same name.
    const folder = pack ? `packages/${pack}/` : from ? from.split("/").slice(0, 2).join("/") : null;
    if (!folder) return null;
    for (const [other, names] of own) if (other.startsWith(folder) && names.has(name)) return `${other}#${name}`;
    return null;
  };
  return { files, functions, variables, madeIn };
}
let sources: ReturnType<typeof readSources> | undefined;
const read = () => {
  sources ??= readSources();
  return sources;
};

/** The name a call or a variable's value has where it is made, and the module it comes from (null: its own). */
const importOf = (bound: Path, name: string) => ({
  name: (bound.path.node.imported?.name as string | undefined) ?? name,
  source: bound.path.parentPath?.isImportDeclaration() ? (bound.path.parent.source.value as string) : null,
});

/** Every read of the clock made while drawing, the web's own code and the packages' it is built with. */
export async function clockReads(): Promise<ClockRead[]> {
  const { files, functions, madeIn } = await read();

  /**
   * The functions that read the clock when called (`file#name`), each with how many arguments leave its time out
   * (`now = new Date()` after three: 3; one that reads it inside, whatever it is given: Infinity).
   */
  const reads = new Map<string, number>();
  type Call = {
    file: string;
    at: Path;
    name: string;
    source: string | null;
    given: number;
    fn: string | null;
    top: boolean;
    /** In the default of a parameter: whose, and which. */
    givenAt?: { fn: string; key: number } | null;
  };
  const calls: Call[] = [];
  const clocks: Omit<Call, "name" | "source" | "given">[] = [];
  for (const [file, ast] of files) {
    const add = (at: Path) => {
      const fn = runsIn(at);
      const name = fn && nameOf(fn);
      return { file, at, fn: name, top: Boolean(name && !fn.getFunctionParent()) };
    };
    traverse(ast, {
      enter(path: Path) {
        // In a parameter's default (`now = new Date()`, `day = localDay()`): a time the caller may give.
        const param = path.findParent(
          (p: Path) => p.isFunction() || (p.isAssignmentPattern() && p.listKey === "params"),
        );
        const inDefault = param?.isAssignmentPattern() ?? false;
        if (isClock(path)) {
          if (inDefault) {
            const name = nameOf(param.parentPath);
            if (name && !DRAWS.test(name) && !param.parentPath.getFunctionParent())
              reads.set(`${file}#${name}`, param.key);
          } else clocks.push(add(path));
        } else if (path.isCallExpression() && path.node.callee.type === "Identifier") {
          const { name } = path.node.callee;
          const bound = path.scope.getBinding(name);
          // An import, or a function of the module itself: what a component is given has a name of its own.
          if (!bound?.scope.path.isProgram()) return;
          const defaultOf = inDefault && nameOf(param.parentPath);
          calls.push({
            givenAt: defaultOf ? { fn: `${file}#${defaultOf}`, key: param.key } : null,
            ...add(path),
            ...importOf(bound, name),
            given: namesTime(path) ? Number.POSITIVE_INFINITY : path.node.arguments.length,
          });
        }
      },
    });
  }
  for (const { file, fn, top } of clocks)
    if (fn && top && !DRAWS.test(fn) && !NOT_THE_TIME.has(`${file}#${fn}`))
      reads.set(`${file}#${fn}`, Number.POSITIVE_INFINITY);
  const made = new Map(
    calls.map((c) => [c, c.source ? madeIn(functions, c.file, c.source, c.name) : `${c.file}#${c.name}`]),
  );
  const leavesOut = (call: Call) =>
    call.given !== Number.POSITIVE_INFINITY && call.given <= (reads.get(made.get(call) ?? "") ?? -1);
  // Whoever calls one of them without the time reads it too.
  for (let more = true; more; ) {
    more = false;
    for (const call of calls) {
      const { file, fn, top, givenAt } = call;
      if (givenAt) {
        if (!reads.has(givenAt.fn) && leavesOut(call)) {
          reads.set(givenAt.fn, givenAt.key);
          more = true;
        }
        continue;
      }
      const caller = `${file}#${fn}`;
      if (
        !fn ||
        !top ||
        NOT_THE_TIME.has(caller) ||
        DRAWS.test(fn) ||
        reads.get(caller) === Number.POSITIVE_INFINITY ||
        !leavesOut(call)
      )
        continue;
      reads.set(caller, Number.POSITIVE_INFINITY);
      more = true;
    }
  }

  const found: ClockRead[] = [];
  const say = ({ file, at }: { file: string; at: Path }, call: string) => {
    const fn = runsIn(at);
    const inside = fn && nameOf(fn);
    if (inside && DRAWS.test(inside)) found.push({ file, line: at.node.loc.start.line, inside, call });
  };
  for (const clock of clocks) say(clock, clock.at.isNewExpression() ? "new Date()" : "Date.now()");
  for (const call of calls) if (!call.givenAt && leavesOut(call)) say(call, call.name);
  return found.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

/** Every variable of a component or a hook that takes a module's own as it is now, and would be read later instead. */
export async function movedReads(): Promise<string[]> {
  const { files, variables, madeIn } = await read();
  const found: string[] = [];
  for (const [file, ast] of files)
    traverse(ast, {
      VariableDeclarator(path: Path) {
        // `held!` too. Any other value (`held ?? null`, `box.held`, a call) is read where it stands.
        const value = path.node.init?.type === "TSNonNullExpression" ? path.node.init.expression : path.node.init;
        if (value?.type !== "Identifier") return;
        const bound = path.scope.getBinding(value.name);
        if (!bound?.scope.path.isProgram()) return;
        const { name, source } = importOf(bound, value.name);
        if (source ? !madeIn(variables, file, source, name) : !variables.get(file)?.has(name)) return;
        const drawn = path.findParent((p: Path) => p.isFunction() && DRAWS.test(nameOf(p) ?? ""));
        if (drawn) found.push(`${file}: ${nameOf(drawn)} takes \`${name}\``);
      },
    });
  return found.sort();
}
