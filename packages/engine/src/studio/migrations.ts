/// <reference path="./sql/raw.d.ts" />
import { sha256 } from "../crypto";
import type { Files, Scope } from "./access";
import { uuid } from "./access";
import { planMigrations } from "./manifest";
import { invalid, ProviderFailure } from "./providers";
import filesSql from "./sql/files.sql" with { type: "text" };
import schema from "./sql/records.sql" with { type: "text" };

const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'";
export function initializeStore(s: Scope, issuer: string) {
  if (new URL(issuer).href !== issuer || !issuer.startsWith("https://") || issuer.includes("\\"))
    throw invalid("issuer_url");
  return (
    schema +
    "\n" +
    filesSql +
    "\ninsert into workspace_store.binding(issuer, organization_id, application_id) values (" +
    [issuer, uuid.parse(s.orgId), uuid.parse(s.appId)].map(literal).join(", ") +
    ");\n"
  );
}
const ident = (raw: string) => {
  if (!/^[a-z][a-z0-9_]{0,47}$/.test(raw)) throw invalid("migration_name");
  return '"' + raw + '"';
};
function column(text: string, initial: boolean) {
  const match =
    /^([a-z][a-z0-9_]*)\s+(uuid|text|integer|bigint|boolean|numeric|date|jsonb|timestamptz)(?:\s+(primary key|not null|null))?$/.exec(
      text.trim(),
    );
  if (!match || (!initial && match[3] && match[3] !== "null")) throw invalid("migration_column");
  return ident(match[1] ?? "") + " " + match[2] + (match[3] ? " " + match[3] : "");
}
/** Never submit arbitrary project SQL under the Management API's privileged role.
 * Reconstruct a narrow additive grammar from identifiers and closed enum values.
 * No functions, default expressions, extension changes, privilege grants or DML here. */
export function compatibleSql(text: string): string {
  const statements = text
    .replace(/--[^\n]*/g, "")
    .split(";")
    .map((v) => v.trim().toLowerCase().replace(/\s+/g, " "))
    .filter(Boolean);
  if (!statements.length || statements.length > 80) throw invalid("migration_size");
  const lines = ["set local lock_timeout = '3s';", "set local statement_timeout = '20s';"];
  for (const statement of statements) {
    const create = /^create table (?:workspace_schema\.)?(\w+)\s*\(([^()]+)\)$/.exec(statement);
    if (create) {
      const table = "workspace_schema." + ident(create[1] ?? "");
      const fields = (create[2] ?? "").split(",").map((f) => column(f, true));
      if (!fields.length || fields.length > 100) throw invalid("migration_size");
      lines.push(
        "create table " + table + " (" + fields.join(", ") + ");",
        "alter table " + table + " enable row level security;",
        "revoke all on " + table + " from public,anon,authenticated;",
      );
      continue;
    }
    const change = /^alter table (?:workspace_schema\.)?(\w+) add (?:column )?(.+)$/.exec(statement);
    if (change) {
      lines.push(
        "alter table workspace_schema." +
          ident(change[1] ?? "") +
          " add column " +
          column(change[2] ?? "", false) +
          ";",
      );
      continue;
    }
    const index = /^create index (\w+) on (?:workspace_schema\.)?(\w+)\s*\(([\w, ]+)\)$/.exec(statement);
    if (index) {
      const fields = (index[3] ?? "").split(",").map((f) => ident(f.trim()));
      lines.push(
        "create index " +
          ident(index[1] ?? "") +
          " on workspace_schema." +
          ident(index[2] ?? "") +
          " (" +
          fields.join(", ") +
          ");",
      );
      continue;
    }
    throw new ProviderFailure("refused", "migration_review");
  }
  return lines.join("\n");
}
export type Step = { name: string; path: string; query: string };
export function managedPlan(s: Scope, issuer: string, files: Files): Step[] {
  const { next, added } = planMigrations({}, files);
  const setup = initializeStore(s, issuer);
  const result = [{ name: "workspace_base_" + sha256(setup).slice(0, 32), path: "workspace_base", query: setup }];
  for (const path of added) {
    const key = "workspace_step_" + sha256(path).slice(0, 16) + "_" + String(next[path]).slice(0, 24);
    result.push({ name: key, path, query: compatibleSql(files[path] ?? "") });
  }
  return result;
}
export function unapplied(plan: Step[], existing: string[], restore: boolean) {
  const managed = existing.filter((name) => name.startsWith("workspace_"));
  if (managed.some((name, i) => plan[i]?.name !== name)) throw new ProviderFailure("conflict", "migration_history");
  if (restore && managed.length !== plan.length) throw new ProviderFailure("refused", "migration_restore");
  return plan.slice(managed.length);
}
