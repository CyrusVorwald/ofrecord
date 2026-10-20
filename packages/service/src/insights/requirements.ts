import * as contracts from "@ofrecord/schemas/contracts/insights";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { idKey, pagedRowsBy } from "../pagination.ts";
import type { SqlField } from "../query/compile.ts";
import { valueNames } from "../query/words.ts";
import { implement } from "../registry/definition.ts";
import { subjectList } from "./lists.ts";
import { subjectFrom } from "./rows.ts";

/**
 * The Requirements list (docs/api-surface.md, `list-requirements`; wave 6): where a drill on
 * requirements lands. Its rows are chosen by the one case query over case Requirements, and each
 * one's status, closing, and timeliness are those fields' own SQL at the list's instant, so a row
 * reads as the filter judged it.
 */

type Item = z.input<typeof contracts.RequirementListItem>;

const sort = {
  name: "list-requirements",
  direction: "asc" as const,
  keys: [idKey(sql`cr.id`)],
};

const listRequirements = implement(contracts.listRequirements, {
  scope: "project",
  async handler(ctx, input) {
    const { query, where, head } = await subjectList(ctx, "requirements", input);
    const field = (key: string) =>
      (query.catalog.fieldOf("requirements", key) as SqlField).column?.(query.env) ?? sql`NULL`;
    const found = await pagedRowsBy<Omit<Item, "requirement_name">>(
      ctx.tx,
      input,
      sort,
      (p) =>
        sql`SELECT cr.id, c.id AS case_id, c.number AS case_number, c.title AS case_title, cr.requirement_id,
                   cr.kind, ${field("status")} AS status, cr.opened_at, cr.due_at, ${field("closed")} AS closed_at,
                   ${field("timeliness")} AS timeliness${p.keys}
              FROM ${subjectFrom("requirements")}
             WHERE ${where} AND ${p.after} ${p.tail}`,
    );
    const names = await valueNames(ctx, {
      subject: "requirements",
      field: "requirement",
      values: [...new Set(found.items.map((r) => r.requirement_id))],
      catalog: query.catalog,
    });
    return {
      next_cursor: found.next_cursor,
      ...head,
      items: found.items.map((r) => ({
        ...r,
        requirement_name: names.get(r.requirement_id) ?? r.requirement_id,
      })),
    };
  },
});

export const requirementListOperations = [listRequirements];
