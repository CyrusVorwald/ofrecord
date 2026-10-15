import * as contracts from "@ofrecord/schemas/contracts/cases";
import { sql } from "drizzle-orm";
import { countValues } from "../query/counts.ts";
import { implement } from "../registry/definition.ts";
import { caseListWhere } from "./reads.ts";

/**
 * `count-case-values` (docs/api-surface.md, The case query): a filter menu's per-value counts over
 * the Cases a list's other filters keep (`countValues`).
 */
const countCaseValues = implement(contracts.countCaseValues, {
  scope: "project",
  async handler(ctx, input) {
    const asOf = input.as_of ?? null;
    const { values, field, ...list } = input;
    const { where, catalog, env } = await caseListWhere(ctx, input.project_id, list, asOf);
    return countValues(ctx, {
      subject: "cases",
      from: sql`cases c`,
      where,
      catalog,
      env,
      asOf,
      field,
      values,
    });
  },
});

export const caseValueCountOperations = [countCaseValues];
