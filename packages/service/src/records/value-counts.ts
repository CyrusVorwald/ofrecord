import * as contracts from "@ofrecord/schemas/contracts/data";
import { sql } from "drizzle-orm";
import { countValues } from "../query/counts.ts";
import { queryWhere } from "../query/index.ts";
import { implement } from "../registry/definition.ts";
import { recordListScope } from "./index.ts";

/**
 * `count-record-values` (docs/api-surface.md, Data): a records list's filter menu's per-value
 * counts over the Records its other filters keep (`countValues`), as `list-records` reads them.
 */
const countRecordValues = implement(contracts.countRecordValues, {
  scope: "handler",
  async handler(ctx, input) {
    const asOf = input.as_of ?? null;
    const { where, catalog, env } = await queryWhere(ctx, {
      subject: "records",
      place: { objectId: input.object_id },
      filters: input.filter ? [{ filter: input.filter, path: ["filter"] }] : [],
      asOf,
    });
    return countValues(ctx, {
      subject: "records",
      from: sql`records`,
      where: sql`${recordListScope(ctx, input)} AND ${where}`,
      catalog,
      env,
      asOf,
      field: input.field,
      values: input.values,
    });
  },
});

export const recordValueCountOperations = [countRecordValues];
