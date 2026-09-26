import { type TableName, tableNames } from "./grants.ts";
import { renderSql } from "./policies.ts";

/**
 * Prints what a custom migration writes for each named table: row-level security, policies,
 * grants, and standard triggers. `pnpm --filter @ofrecord/db render <table>...`
 */
const requested = process.argv.slice(2);
if (requested.length === 0) {
  console.error("Name one or more tables.");
  process.exit(1);
}
const unknown = requested.filter((t) => !(tableNames as string[]).includes(t));
if (unknown.length > 0) {
  console.error(`Not in grants.ts: ${unknown.join(", ")}`);
  process.exit(1);
}
console.log((requested as TableName[]).map(renderSql).join("\n"));
