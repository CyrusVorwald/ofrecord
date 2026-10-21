import {
  byCodeUnit,
  humanizeKey,
  joinNames,
  pendingOf,
  permissions,
  waitingOnPhrase,
  waitingOnShort,
} from "@ofrecord/engine";
import type { Requirement } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/insights";
import { type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import { asksAnyone, decidedOn, uuid, waitingOn } from "../cases/eligibility.ts";
import { causeSentence, type StoredCause } from "../cases/no-one.ts";
import { unattendedAt, unattendedCauseAt } from "../cases/unattended-at.ts";
import { actorNames } from "../members.ts";
import { idKey, pagedRowsBy, type SortKey } from "../pagination.ts";
import { assignmentOpenAt } from "../query/case-fields.ts";
import type { SqlField } from "../query/compile.ts";
import { valueNames } from "../query/words.ts";
import { implement } from "../registry/definition.ts";
import { subjectList } from "./lists.ts";
import { subjectFrom } from "./rows.ts";

/**
 * The Requirements list (docs/api-surface.md, `list-requirements`; wave 6): where a drill on
 * requirements lands, and a list a person works in (wave 7, CL-6). Its rows are chosen by the one
 * case query over case Requirements, and each one's status, closing, and timeliness are those
 * fields' own SQL at the list's instant, so a row reads as the filter judged it. What needs a look
 * leads: the open ones past due, by due time, then the open ones by due time, those with none
 * after, then those not started, then the closed, the most recently closed first.
 */

type Item = z.input<typeof contracts.RequirementListItem>;

/** A whole number key, carried as text, negative or not. */
const numberKey = (column: SQL): SortKey => ({
  column,
  cursor: { text: sql`${column}::text` },
  parse: (v) => (/^-?\d{1,19}$/.test(v) ? sql`${v}::bigint` : null),
});

const sort = {
  name: "list-requirements:urgency",
  direction: "asc" as const,
  keys: [numberKey(sql`x.rank`), numberKey(sql`x.at`), idKey(sql`x.id`)],
};

/** Epoch microseconds of an instant, for an order key. */
const micros = (at: SQL) => sql`(extract(epoch FROM ${at}) * 1000000)::bigint`;

type Row = Omit<
  Item,
  "requirement_name" | "waiting_on_short" | "waiting_on" | "no_one_able" | "no_one_able_reason"
> & {
  own_name: string | null;
  actor_ids: string[];
  roles: string[];
  waiting_on_you: boolean;
  unattended: boolean;
  cause: StoredCause | null;
  /** Its rule and how many have decided it, which join whom it waits on as the case page does. */
  satisfied_by: Requirement["satisfiedBy"] | null;
  decided: number;
};

const listRequirements = implement(contracts.listRequirements, {
  scope: "project",
  async handler(ctx, input) {
    const { query, where, head } = await subjectList(ctx, "requirements", input);
    const env = query.env;
    const field = (key: string) =>
      (query.catalog.fieldOf("requirements", key) as SqlField).column?.(env) ?? sql`NULL`;
    const open = sql`(${field("status")}) IN ('open', 'needs_reconfirmation')`;
    const rank = sql`CASE WHEN ${open} THEN (CASE WHEN ${field("timeliness")} = 'overdue' THEN 0 WHEN cr.due_at IS NULL THEN 2 ELSE 1 END)
                          WHEN (${field("status")}) = 'blocked' THEN 3 ELSE 4 END`;
    const at = sql`CASE WHEN ${open} AND cr.due_at IS NOT NULL THEN ${micros(sql`cr.due_at`)}
                        WHEN NOT ${open} AND (${field("status")}) <> 'blocked' THEN -${micros(sql`COALESCE(${field("closed")}, cr.opened_at, c.created_at)`)}
                        ELSE 0 END`;
    // The name the evaluation stored with the row, as every list reads it (`requirementNameOf`),
    // else any version of its Process names it, as an amendment adds one.
    const ownName = sql`COALESCE(cr.name,
        (SELECT x->>'name' FROM process_versions pv, jsonb_array_elements(pv.definition->'requirements') x
          WHERE pv.process_id = c.process_id AND x->>'id' = cr.requirement_id ORDER BY pv.created_at DESC LIMIT 1))`;
    // Its rule, as it was added or as the case's version defines it.
    const satisfiedBy = sql`COALESCE(cr.spec->'satisfiedBy',
        (SELECT x->'satisfiedBy' FROM process_versions pv, jsonb_array_elements(pv.definition->'requirements') x
          WHERE pv.id = c.process_version_id AND x->>'id' = cr.requirement_id LIMIT 1))`;
    const asOf = env.asOf ? env.at : undefined;
    const manages = ctx.permissions.project(input.project_id).has(permissions.manageAssignments);
    // Whom an open one waits on, as the case list reads it.
    const waits = sql`LEFT JOIN LATERAL (
          SELECT COALESCE(array_agg(a.assignee_actor_id) FILTER (WHERE a.assignee_actor_id IS NOT NULL), '{}') AS actor_ids,
                 COALESCE(array_agg(DISTINCT a.assignee_role) FILTER (WHERE a.assignee_role IS NOT NULL AND ${asksAnyone}), '{}') AS roles,
                 COALESCE(bool_or(${waitingOn(uuid(ctx.actor.id))}), false) AS waiting_on_you
            FROM assignments a WHERE a.case_requirement_id = cr.id AND ${assignmentOpenAt(env)}
        ) w ON true`;
    const found = await pagedRowsBy<Row>(
      ctx.tx,
      input,
      sort,
      (p) =>
        sql`SELECT x.*${p.keys} FROM (
              SELECT cr.id, c.id AS case_id, c.number AS case_number, c.title AS case_title, cr.requirement_id,
                     cr.kind, ${field("status")} AS status, cr.opened_at, cr.due_at, ${field("closed")} AS closed_at,
                     ${field("timeliness")} AS timeliness, ${ownName} AS own_name,
                     w.actor_ids, w.roles, w.waiting_on_you, ${unattendedAt(asOf)} AS unattended,
                     ${unattendedCauseAt(asOf)} AS cause, ${satisfiedBy} AS satisfied_by,
                     ${decidedOn(env.at)} AS decided, ${rank} AS rank, ${at} AS at
                FROM ${subjectFrom("requirements")} ${waits}
               WHERE ${where}) x
             WHERE ${p.after} ${p.tail}`,
    );
    const unnamed = found.items.filter((r) => r.own_name === null).map((r) => r.requirement_id);
    const names = unnamed.length
      ? await valueNames(ctx, {
          subject: "requirements",
          field: "requirement",
          values: [...new Set(unnamed)],
          catalog: query.catalog,
        })
      : new Map<string, string>();
    const actors = await actorNames(ctx.tx, [
      ...new Set(
        found.items.flatMap((r) => [
          ...r.actor_ids,
          ...(r.cause?.kind === "starter_only" ? [r.cause.starter_actor_id] : []),
        ]),
      ),
    ]);
    return {
      next_cursor: found.next_cursor,
      ...head,
      items: found.items.map(
        ({
          own_name,
          actor_ids,
          roles,
          waiting_on_you,
          unattended,
          cause,
          satisfied_by,
          decided,
          ...r
        }) => {
          const named = names.get(r.requirement_id);
          return {
            ...r,
            requirement_name:
              own_name ??
              (named && named !== r.requirement_id ? named : humanizeKey(r.requirement_id)),
            ...waitsOf(
              { ...r, actor_ids, roles, waiting_on_you, unattended, cause, satisfied_by, decided },
              { reader: ctx.actor.id, actors, manages },
            ),
          };
        },
      ),
    };
  },
});

/**
 * Whom an open requirement waits on, in short and in full, and whether no one can act and why, as
 * the case row words it: no one, by the engine's verdict, whatever the pools say; why only for
 * whoever manages assignments, who can fix it. Nothing once it is not open.
 */
function waitsOf(
  r: Pick<
    Row,
    | "status"
    | "actor_ids"
    | "roles"
    | "waiting_on_you"
    | "unattended"
    | "cause"
    | "satisfied_by"
    | "decided"
  >,
  env: { reader: string; actors: Record<string, string>; manages: boolean },
) {
  const isOpen = r.status === "open" || r.status === "needs_reconfirmation";
  const noOne = isOpen && r.unattended;
  const waiting = {
    actorIds: noOne ? [] : [...r.actor_ids].sort(byCodeUnit),
    role: !noOne && r.roles.length ? joinNames([...r.roles].sort(byCodeUnit), "or") : null,
    poolAsksReader: !noOne && r.waiting_on_you,
    reader: env.reader,
    actors: env.actors,
    pending: pendingOf(r.satisfied_by ?? undefined, r.decided),
  };
  return {
    waiting_on_short: isOpen ? waitingOnShort(waiting) : null,
    waiting_on: isOpen ? waitingOnPhrase(waiting) : null,
    no_one_able: noOne,
    no_one_able_reason: noOne && r.cause && env.manages ? causeSentence(r.cause, env.actors) : null,
  };
}

export const requirementListOperations = [listRequirements];
