import { uuidv7 } from "@ofrecord/db/ids";
import { addCalendar, delegationSentence, delegationStanding } from "@ofrecord/engine";
import { type DelegationRow, delegableKinds } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/assignments";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { audit } from "./audit/log.ts";
import { type OrganizationNames, organizationNames } from "./cases/load-state.ts";
import { invalidFields, notFound, notPermitted, refused } from "./errors.ts";
import { pagedRows } from "./pagination.ts";
import { effectivePermissions, readAllCases } from "./permissions.ts";
import { implement, type OperationContext } from "./registry/definition.ts";
import { scopeOf } from "./scope.ts";
import { exactlyOne, one } from "./session/index.ts";
import { textArray } from "./sql.ts";

/**
 * Delegations (2; docs/case-model.md, Authority; docs/api-surface.md, Assignments and Decisions):
 * in one Project, a Member lets another decide Requirements of some kinds for them for a period, as
 * SAP's substitution rules and Workday's delegations hand over approvals for an absence. A soft
 * write in the audit log that creates no Assignment and changes no Case; the engine decides by
 * `now` which delegations hold. Made and revoked by the delegator, or by whoever manages the
 * Project's assignments, as row-level security holds it too.
 */
const columns = sql`id, project_id, from_actor_id, to_actor_id, requirement_kinds, starts_at, ends_at, revoked_at, created_by_actor_id`;

type Stored = Omit<z.input<typeof DelegationRow>, "standing" | "text" | "may_revoke"> & {
  created_by_actor_id: string;
};

const MANAGE = "project.assignments.manage";

/**
 * The delegator, or whoever manages the Project's assignments: the policy's rule, asked here so a
 * write it would refuse answers 403 rather than changing nothing.
 */
const mayChange = (ctx: OperationContext, row: Pick<Stored, "from_actor_id" | "project_id">) =>
  row.from_actor_id === ctx.actor.id || ctx.permissions.project(row.project_id).has(MANAGE);

/** A stored delegation as the reader reads it: its standing now and the engine's sentence. */
function shown(
  ctx: OperationContext,
  { created_by_actor_id: by, ...row }: Stored,
  actors: Record<string, string>,
): z.input<typeof DelegationRow> {
  const d = {
    from: row.from_actor_id,
    to: row.to_actor_id,
    kinds: row.requirement_kinds,
    startsAt: new Date(row.starts_at),
    endsAt: new Date(row.ends_at),
    ...(row.revoked_at ? { revokedAt: new Date(row.revoked_at) } : {}),
  };
  const standing = delegationStanding(d, ctx.now);
  return {
    ...row,
    standing,
    text: delegationSentence({ ...d, by }, actors, ctx.now, ctx.actor.id),
    may_revoke: (standing === "in_force" || standing === "scheduled") && mayChange(ctx, row),
  };
}

async function shownById(ctx: OperationContext, id: string, names: OrganizationNames) {
  const row = await exactlyOne<Stored>(
    ctx.tx,
    sql`SELECT ${columns} FROM delegations WHERE id = ${id}`,
    "delegation",
  );
  return shown(ctx, row, names.actors);
}

/** The audit entry of a delegation's write, and its event, which the delegate's lists read again. */
async function record(
  ctx: OperationContext,
  kind: "delegation.created" | "delegation.revoked",
  row: Pick<Stored, "id" | "project_id">,
  detail: Record<string, unknown>,
) {
  await audit(ctx.tx, scopeOf(ctx), {
    kind,
    actorId: ctx.actor.id,
    channel: ctx.channel,
    subjectKind: "delegation",
    subjectId: row.id,
    detail,
  });
  ctx.emit([
    { type: "delegation.changed", subjectId: row.id, projectId: row.project_id, payload: {} },
  ]);
}

const listDelegations = implement(contracts.listDelegations, {
  scope: "handler",
  async handler(ctx, input) {
    const me = ctx.actor.id;
    const found = await pagedRows<Stored>(
      ctx.tx,
      input,
      contracts.listDelegations.name,
      sql`id`,
      (p) => sql`SELECT ${columns} FROM delegations
           WHERE ${ctx.permissions.projectFilter("project.read")}
             AND (${input.project_id ?? null}::uuid IS NULL OR project_id = ${input.project_id ?? null}::uuid)
             AND (from_actor_id = ${me} OR to_actor_id = ${me} OR ${ctx.permissions.projectFilter(MANAGE)})
             AND ${p.after} ${p.tail}`,
    );
    const { actors } = await organizationNames(ctx.tx);
    return { ...found, items: found.items.map((row) => shown(ctx, row, actors)) };
  },
});

/** An active Member's name, or not found: a delegator or delegate is a person of the Organization. */
async function memberName(ctx: OperationContext, actorId: string): Promise<string> {
  const member = await one<{ name: string }>(
    ctx.tx,
    sql`SELECT a.display_name AS name FROM members m JOIN actors a ON a.id = m.actor_id
         WHERE m.actor_id = ${actorId} AND m.status = 'active' AND a.disabled_at IS NULL`,
  );
  if (!member) throw notFound("That member was not found.");
  return member.name;
}

/**
 * Refuses a delegate who could not decide for others in the Project: one who does not read every
 * Case there or complete Assignments, so row-level security needs no change, and one requester
 * never covers for another (docs/tenancy-and-authorization.md, Eligibility).
 */
async function requireDelegate(
  ctx: OperationContext,
  names: OrganizationNames,
  projectId: string,
  actorId: string,
) {
  const name = await memberName(ctx, actorId);
  const held = (await effectivePermissions(ctx.tx, actorId)).project(projectId);
  if (held.has(readAllCases) && held.has("project.assignments.complete")) return;
  throw refused({
    code: "delegate-not-permitted",
    message: `${name} cannot decide for others in ${names.projects[projectId] ?? "this project"}, since they cannot read every case there or decide.`,
  });
}

/** What is wrong with a delegation's end: none before its start, and none past five years on. */
const endProblem = (startsAt: Date, endsAt: Date): string | null => {
  if (endsAt <= startsAt) return "Choose a later end.";
  return endsAt > addCalendar(startsAt, 60, 0) ? "Choose an end within five years." : null;
};

const delegate = implement(contracts.delegate, {
  scope: "project",
  async handler(ctx, input) {
    const from = input.from_actor_id ?? ctx.actor.id;
    if (from !== ctx.actor.id) ctx.require(MANAGE, input.project_id);
    // No one names themselves delegate, of their own delegation or of one they make for another.
    if (input.to_actor_id === from || input.to_actor_id === ctx.actor.id)
      throw invalidFields([{ path: ["to_actor_id"], message: "Choose someone else." }]);
    // A delegation never starts before it is made, so a read as of an earlier instant never sees it hold.
    const startsAt = input.starts_at && input.starts_at > ctx.now ? input.starts_at : ctx.now;
    const problem = endProblem(startsAt, input.ends_at);
    if (problem) throw invalidFields([{ path: ["ends_at"], message: problem }]);
    if (from !== ctx.actor.id) await memberName(ctx, from);
    const names = await organizationNames(ctx.tx);
    await requireDelegate(ctx, names, input.project_id, input.to_actor_id);
    const id = uuidv7();
    // In the order the product lists the kinds, so one delegation always reads the same.
    const kinds = delegableKinds.filter((k) => input.requirement_kinds.includes(k));
    await ctx.tx.execute(
      sql`INSERT INTO delegations (id, organization_id, project_id, from_actor_id, to_actor_id, requirement_kinds, starts_at, ends_at, created_at, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${input.project_id}, ${from}, ${input.to_actor_id}, ${textArray(kinds)},
                  ${startsAt}, ${input.ends_at}, ${ctx.now}, ${ctx.actor.id})`,
    );
    await record(
      ctx,
      "delegation.created",
      { id, project_id: input.project_id },
      {
        from_actor_id: from,
        to_actor_id: input.to_actor_id,
        requirement_kinds: kinds,
        starts_at: startsAt.toISOString(),
        ends_at: input.ends_at.toISOString(),
      },
    );
    return shownById(ctx, id, names);
  },
});

const revokeDelegation = implement(contracts.revokeDelegation, {
  scope: "project",
  async handler(ctx, input) {
    const row = await one<Stored>(
      ctx.tx,
      sql`SELECT ${columns} FROM delegations WHERE id = ${input.delegation_id} AND project_id = ${input.project_id}`,
    );
    if (!row) throw notFound("That delegation was not found.");
    if (!mayChange(ctx, row))
      throw notPermitted("Only its delegator or someone who manages assignments can revoke it.");
    const revoked = await one(
      ctx.tx,
      sql`UPDATE delegations SET revoked_at = ${ctx.now} WHERE id = ${row.id} AND revoked_at IS NULL RETURNING id`,
    );
    if (revoked) await record(ctx, "delegation.revoked", row, {});
    return shownById(ctx, row.id, await organizationNames(ctx.tx));
  },
});

export const delegationOperations = [listDelegations, delegate, revokeDelegation];
