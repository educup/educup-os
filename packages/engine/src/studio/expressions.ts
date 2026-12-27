import { z } from "zod";
import { ValidationError } from "../errors";
import { type Files, sha, uuid } from "./access";
import { fileOf } from "./source";
export const identifier = z.string().regex(/^[a-z][a-z0-9_]{0,47}$/);
export const functionsList = z.array(identifier).min(1).max(16);
const literal = z.union([z.string().max(1024), z.number().finite(), z.boolean(), z.null()]);
const ref = z.union([z.object({ field: identifier }).strict(), z.object({ value: literal }).strict()]);
const formula = z
  .object({
    op: z.enum([
      "sum",
      "difference",
      "product",
      "ratio",
      "min",
      "max",
      "count",
      "join",
      "equal",
      "if",
      "days",
      "upper",
      "lower",
      "copy",
    ]),
    args: z.array(ref).min(1).max(32),
  })
  .strict();
const definition = z.object({ output: z.record(identifier, formula) }).strict();
export const edgeArguments = z.record(identifier, z.union([literal, z.array(literal).max(256)]));
export const edgeReceipt = z
  .object({
    id: uuid,
    slug: z.string().regex(/^workspace-[a-f0-9]{40}$/),
    version: z.number().int().positive(),
    digest: sha,
  })
  .strict();
export type EdgeReceipt = z.infer<typeof edgeReceipt>;
export type EdgeInput = {
  projectId: string;
  subject: string;
  releaseId: string;
  name: string;
  args: z.infer<typeof edgeArguments>;
  receipt: EdgeReceipt;
};
type Definition = z.infer<typeof definition>;
export function functionPlan(names: string[], files: Files) {
  const actions: Record<string, Definition> = {};
  for (const name of functionsList.parse(names)) {
    const path = "functions/" + name + ".json";
    try {
      const raw = fileOf(files, path);
      if (!raw || raw.length > 16000 || Object.hasOwn(actions, name)) throw Error();
      const body = definition.parse(JSON.parse(raw));
      const count = Object.keys(body.output).length;
      if (!count || count > 32) throw Error();
      for (const item of Object.values(body.output)) {
        const arity: Record<string, number> = {
          if: 3,
          ratio: 2,
          difference: 2,
          equal: 2,
          days: 2,
          copy: 1,
          upper: 1,
          lower: 1,
        };
        if (Object.hasOwn(arity, item.op) && arity[item.op] !== item.args.length) throw Error();
      }
      actions[name] = body;
    } catch {
      throw new ValidationError("Check the function expression and its argument count", "app_build_failed", {
        paths: [path],
      });
    }
  }
  return actions;
}
