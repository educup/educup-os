/// <reference path="./template/lock.d.ts" />
import type { Files } from "./access";
import type { Manifest } from "./manifest";
import type { Template } from "./starters";
import lock from "./template/vite-bun.lock" with { type: "text" };
import dependencies from "./template/vite-package.json";

const button = `import type {ComponentProps} from "react";
import {cva,type VariantProps} from "class-variance-authority";
import {cn} from "@/lib/utils";
const style=cva("inline-flex items-center justify-center rounded-lg px-4 py-2 font-medium transition-colors focus-visible:ring-2 disabled:opacity-60",{
 variants:{variant:{default:"bg-emerald-800 text-white",outline:"border border-current bg-transparent text-inherit"}},
 defaultVariants:{variant:"default"}
});
export function Button({variant,className,...props}:ComponentProps<"button">&VariantProps<typeof style>){
 return <button type="button" {...props} className={cn(style({variant}), className)}/>;
}
`;
const utils = `import {clsx,type ClassValue} from "clsx";
import {twMerge} from "tailwind-merge";
export const cn=(...values:ClassValue[])=>twMerge(clsx(values));
`;
const config = (portal: boolean) => `import {defineConfig} from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
export default defineConfig({
 plugins:[react(),tailwindcss()],
 resolve:{alias:{"@":new URL("./src",import.meta.url).pathname}},
 server:{port:5173,strictPort:true},
 build:{
   sourcemap:false,cssCodeSplit:false,modulePreload:false,
   rolldownOptions:{
     input:${portal ? '["index.html","internal.html"]' : '"index.html"'},
     output:{entryFileNames:"assets/app.js",assetFileNames:"assets/[name][extname]"}
   }
 }
});
`;
const pretty = (x: unknown) => JSON.stringify(x, null, 2) + "\n";
const compiler = {
  compilerOptions: {
    target: "ES2022",
    lib: ["ES2022", "DOM", "DOM.Iterable"],
    module: "ESNext",
    moduleResolution: "Bundler",
    allowJs: true,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    jsx: "react-jsx",
    types: ["vite/client"],
    paths: { "@/*": ["./src/*"] },
  },
  include: ["src"],
};
const behavior = `import {test,expect} from "bun:test";
test("the app can be built from this checkout",async()=>{
 const app=Bun.YAML.parse(await Bun.file("app.yaml").text());
 expect(app.output).toBe("dist");
 expect(await Bun.file(app.entry).exists()).toBeTrue();
 expect((await Bun.file("src/main.tsx").text())).toContain("createRoot");
 expect(await Bun.file("web/base.css").exists()).toBeTrue();
});
`;
/** Markup comes exclusively from our versioned components. Names and descriptions are
 * JSX string expressions to keep user content out of the template grammar. */
export function viteProject(
  source: Files,
  manifest: Manifest,
  kind: Template,
  content: string,
  description: string,
  title: string,
): Files {
  const portal = kind === "portal";
  const shell = (body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body>${body}</body></html>
`;
  const appPage = shell('<div id="root"></div><script type="module" src="/src/main.tsx"></script>');
  const ui = content
    .replaceAll("class=", "className=")
    .replaceAll("maxlength=", "maxLength=")
    .replaceAll('maxLength="80"', "maxLength={80}")
    .replaceAll('maxLength="100"', "maxLength={100}")
    .replaceAll('rows="6"', "rows={6}")
    .replaceAll(/<input([^>]+)>/g, "<input$1 />")
    .replaceAll(
      /<button([^>]*?)>/g,
      (_, props: string) => "<Button " + (props.includes("type=") ? "" : 'type="submit" ') + props.trim() + ">",
    )
    .replaceAll("</button>", "</Button>");
  const actions = (source["web/app.js"] ?? "").replace(/^"use strict";\s*/, "");
  const files: Files = { ...source };
  for (const f of ["serve.mjs", "build.mjs", "web/index.html", "web/internal.html", "web/app.js"]) delete files[f];
  const commands = {
    install: ["bun", "install", "--frozen-lockfile", "--ignore-scripts", "--offline"],
    dev: ["bun", "--bun", "run", "dev"],
    test: ["bun", "test"],
    build: ["bun", "--bun", "run", "build"],
    lint: ["bun", "run", "lint"],
    typecheck: ["bun", "run", "typecheck"],
  };
  Object.assign(files, {
    "package.json": pretty(dependencies),
    "bun.lock": lock,
    "tsconfig.json": pretty(compiler),
    "vite.config.ts": config(portal),
    "components.json": pretty({
      $schema: "https://ui.shadcn.com/schema.json",
      style: "new-york",
      tsx: true,
      rsc: false,
      tailwind: { config: "", css: "src/app.css", baseColor: "slate", cssVariables: true },
      aliases: {
        components: "@/components",
        ui: "@/components/ui",
        utils: "@/lib/utils",
        lib: "@/lib",
        hooks: "@/hooks",
      },
    }),
    "app.yaml": pretty({
      ...manifest,
      commands,
      stack: "vite",
      output: "dist",
      publicRoutes:
        kind === "leave" ? [] : portal ? ["index.html"] : ["index.html", "assets/app.js", "assets/style.css"],
    }),
    "src/app.css": '@import "tailwindcss";\n@import "../web/base.css";\n',
    "src/lib/utils.ts": utils,
    "src/components/ui/button.tsx": button,
    "src/actions.js": "export function setup(){\n" + actions + "\n}\n",
    "src/main.tsx": `import {createRoot} from "react-dom/client";
import {useEffect} from "react";
import {Button} from "@/components/ui/button";
import {setup} from "./actions.js";
import "./app.css";
export function App(){
 useEffect(()=>{setup();},[]);
 return <>
  <header className="flex flex-wrap justify-between items-center gap-3"><div><h1>{${JSON.stringify(manifest.name)}}</h1><p>{${JSON.stringify(description)}}</p></div>
  <Button variant="outline" onClick={()=>window.print()}>Print</Button></header>
  <main id="main">${ui}</main>
  <footer><small>${kind === "leave" ? "Updates require confirmation in the workspace" : "Editable example · Sample data"}</small></footer>
 </>;
}
const root=document.getElementById("root");
if(root)createRoot(root).render(<App/>);
`,
    "index.html": portal
      ? shell("<main><h1>" + title + "</h1><p>Public information</p><a href='internal.html'>Employee area</a></main>")
      : appPage,
    ...(portal ? { "internal.html": appPage } : {}),
    "test/site.test.mjs": behavior,
    "docs/architecture.md":
      "React and TypeScript live in src/. Vite builds dist/. Use the supplied shadcn aliases and Tailwind tokens. The static output has no dependency on the workspace to render. Keep privileged operations behind an approved backend.\n",
    "README.md":
      "# " +
      manifest.name.replaceAll(/[\r\n]/g, " ") +
      "\n\nUse Bun 1.5.0. Install with `" +
      "bun install --frozen-lockfile --ignore-scripts" +
      "`. Start with `" +
      "bun run dev" +
      "`. Run typecheck, lint, test and build with Bun before submitting. Host dist/ on a static server. The managed environment uses a preloaded cache and an offline install. Refresh the image when the lockfile changes.\n",
  });
  return files;
}
