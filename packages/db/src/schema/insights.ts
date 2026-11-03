import { jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, timestamptz } from "./columns.ts";
import { constraints, createdByActorId, organizationId, type Scoped } from "./tenancy.ts";

/** Why a run was kept; equal to `@ofrecord/schemas`' `queryRunReasons`. */
export const queryRunReasons = ["kept", "copied", "exported", "cited", "agent"] as const;

/**
 * A query run (wave 6, slice V2; docs/data-model.md, Insights): a reading that left the screen,
 * stored so it can be replayed: the canonical query and its hash, the instant it is about, who read
 * it, from where, under what access and which permission rule, the rows it counted, the numbers and
 * their hash, and the build that computed them. Append-only: a replay is a new run that names the
 * one it replays. Read by its runner, and by whoever reads every Case of its Project.
 */
export const queryRuns = pgTable(
  "query_runs",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    channel: text("channel").notNull(),
    why: text("why").notNull(),
    spec: jsonb("spec").$type<Record<string, unknown>>().notNull(),
    specHash: text("spec_hash").notNull(),
    asOf: timestamptz("as_of").notNull(),
    basis: jsonb("basis").$type<Record<string, unknown>>().notNull(),
    permission: jsonb("permission").$type<Record<string, unknown>>(),
    rowIds: uuid("row_ids").array().notNull(),
    result: jsonb("result").$type<Record<string, unknown>>().notNull(),
    resultHash: text("result_hash").notNull(),
    codeVersion: text("code_version").notNull(),
    replaysRunId: uuid("replays_run_id"),
    computedAt: timestamptz("computed_at").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("query_runs", t);
    return [
      ...c.scoped(),
      c.sha256(t.specHash),
      c.sha256(t.resultHash),
      c.actor(t.actorId),
      c.oneOf(t.why, queryRunReasons),
      c.ref(t.replaysRunId, (): Scoped => queryRuns, { name: "replays_run_id" }),
      c.index(t.projectId, t.actorId),
      c.index(t.replaysRunId),
    ];
  },
);
