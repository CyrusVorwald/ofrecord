import { readFileSync } from "node:fs";
import { type TableName, tableNames } from "./grants.ts";
import { renderSql } from "./policies.ts";
import { declaredTriggers, renderDeclaredTrigger } from "./triggers.ts";

/** A file of `sql/`, the hand-written layer's declared sources. */
const source = (name: string) =>
  readFileSync(new URL(`../sql/${name}.sql`, import.meta.url), "utf8").trimEnd();

/**
 * What the baseline's prelude runs before the tables: the roles, which belong to the cluster, and
 * the extensions the tables' indexes use.
 */
export function renderPrelude(): string {
  return [source("roles"), source("extensions")].join("\n\n");
}

/**
 * The whole hand-written layer, in the order it can be created after the tables: the rules Drizzle
 * cannot express, the functions, the view, then each table's row-level security, policies, grants
 * and standard triggers, then the declared triggers, whose functions now exist, and last the hold guards'
 * closing, which waits for their triggers.
 */
export function renderSecurity(): string {
  return [
    source("constraints"),
    source("session"),
    source("guards"),
    source("derived"),
    source("records"),
    source("views"),
    tableNames.map(renderSql).join("\n"),
    declaredTriggers.map(renderDeclaredTrigger).join("\n"),
    source("hold-guards"),
  ].join("\n\n");
}

/**
 * `pnpm --filter @ofrecord/db render <table>...` prints what a custom migration writes for each named
 * table: row-level security, policies, grants, and standard triggers. `render --prelude` and
 * `render --all` print the baseline's prelude and security files.
 */
if (import.meta.main) {
  const requested = process.argv.slice(2);
  if (requested[0] === "--prelude") console.log(renderPrelude());
  else if (requested[0] === "--all") console.log(renderSecurity());
  else {
    if (requested.length === 0) {
      console.error("Name one or more tables, or --prelude, or --all.");
      process.exit(1);
    }
    const unknown = requested.filter((t) => !(tableNames as string[]).includes(t));
    if (unknown.length > 0) {
      console.error(`Not in grants.ts: ${unknown.join(", ")}`);
      process.exit(1);
    }
    console.log((requested as TableName[]).map(renderSql).join("\n"));
  }
}
