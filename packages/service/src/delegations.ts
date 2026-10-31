import { uuidv7 } from "@ofrecord/db/ids";
import {
  addCalendar,
  delegationNotice,
  delegationSentence,
  delegationStanding,
  SOMEONE,
} from "@ofrecord/engine";
import { type DelegationRow, delegableKinds } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/assignments";
import { UNDO_HOLD_MS } from "@ofrecord/schemas/undo";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { audit } from "./audit/log.ts";
import { invalidFields, notFound, notPermitted, refused } from "./errors.ts";
import { actorNames } from "./members.ts";
import { createNotices, noticeKey, withdrawDelegationEnded } from "./notifications/index.ts";
import { idPage } from "./pagination.ts";
import { effectivePermissions, readAllCases } from "./permissions.ts";
import { implement, type OperationContext } from "./registry/definition.ts";
import { scopeOf } from "./scope.ts";
import { exactlyOne, one, rows } from "./session/index.ts";
import { textArray, uuidArray } from "./sql.ts";

/**
 * Delegations (2; docs/case-model.md, Authority; docs/api-surface.md, Assignments and Decisions):
 * in one Project, a Member lets another decide Requirements of some kinds for them for a period, as
 * SAP's substitution rules and Workday's delegations hand over approvals for an absence. A soft
 * write in the audit log that creates no Assignment and changes no Case; the engine decides by
 * `now` which delegations hold. Made and revoked by the delegator, or by whoever manages the
 * Project's assignments, as row-level security holds it too.
 */
const columns = sql`id, project_id, from_actor_id, to_actor_id, requirement_kinds, starts_at, ends_at, revoked_at, group_id, time_zone, created_by_actor_id`;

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
    ...(row.time_zone ? { timeZone: row.time_zone } : {}),
  };
  const standing = delegationStanding(d, ctx.now);
  return {
    ...row,
    standing,
    text: delegationSentence({ ...d, by }, actors, ctx.now, ctx.actor.id),
    may_revoke: (standing === "in_force" || standing === "scheduled") && mayChange(ctx, row),
  };
}

/** A stored delegation by its id. */
const storedById = (ctx: OperationContext, id: string) =>
  exactlyOne<Stored>(
    ctx.tx,
    sql`SELECT ${columns} FROM delegations WHERE id = ${id}`,
    "delegation",
  );

/** Where a stored delegation stood at `now`, before any change made now. */
const standingOf = (d: Stored, now: Date) =>
  delegationStanding(
    {
      from: d.from_actor_id,
      to: d.to_actor_id,
      kinds: d.requirement_kinds,
      startsAt: new Date(d.starts_at),
      endsAt: new Date(d.ends_at),
    },
    now,
  );

/** Delegations as the reader reads them, naming only the people they name (service G-9). */
async function shownRows(ctx: OperationContext, found: Stored[]) {
  const actors = await actorNames(ctx.tx, [
    ...new Set(found.flatMap((r) => [r.from_actor_id, r.to_actor_id, r.created_by_actor_id])),
  ]);
  return found.map((row) => shown(ctx, row, actors));
}

const shownById = async (ctx: OperationContext, id: string) =>
  (await shownRows(ctx, [await storedById(ctx, id)]))[0] as z.input<typeof DelegationRow>;

/** The names of the Projects `ids`, for a sentence that names them (service G-9). */
async function projectNames(ctx: OperationContext, ids: readonly string[]) {
  const found = await rows<{ id: string; name: string }>(
    ctx.tx,
    sql`SELECT id, name FROM projects WHERE id = ANY(${uuidArray([...ids])})`,
  );
  return Object.fromEntries(found.map((p) => [p.id, p.name])) as Record<string, string>;
}

/**
 * The audit entry of a delegation's write, and its event, which the delegate's lists read again.
 * One made or revoked for someone else, by whoever manages assignments, names the delegator as the
 * person acted on (review S5), so "Acted on their own item" finds a manager who delegated another's
 * approvals to themselves; one's own is self-service and names no one.
 */
async function record(
  ctx: OperationContext,
  kind: "delegation.created" | "delegation.revoked",
  row: Pick<Stored, "id" | "project_id" | "from_actor_id" | "to_actor_id">,
  detail: Record<string, unknown>,
) {
  const forAnother = row.from_actor_id !== ctx.actor.id;
  await audit(ctx.tx, scopeOf(ctx), {
    kind,
    actorId: ctx.actor.id,
    channel: ctx.channel,
    subjectKind: "delegation",
    subjectId: row.id,
    ...(forAnother ? { affected: { actorId: row.from_actor_id } } : {}),
    detail: { from_actor_id: row.from_actor_id, to_actor_id: row.to_actor_id, ...detail },
  });
  ctx.emit([
    { type: "delegation.changed", subjectId: row.id, projectId: row.project_id, payload: {} },
  ]);
}

/**
 * Tells each delegate of the delegations just made to them, or ended early, in their Inbox and by
 * email at once (wave 7, daily walkthrough D-5): one notice for those made together, naming their
 * projects, as ServiceNow tells a delegate. A delegation changes who may decide, so it is told the
 * moment it is made; one that runs out at its end needs no word, since the first said when.
 */
async function tellDelegates(ctx: OperationContext, made: Stored[], ended?: "back" | "called_off") {
  const together = new Map<string, Stored[]>();
  for (const d of made) {
    const key = `${d.group_id ?? d.id}:${d.to_actor_id}`;
    together.set(key, [...(together.get(key) ?? []), d]);
  }
  const kind = ended ? "delegation_ended" : "delegated";
  // A delegation made again while the news that the last one ended still waits withdraws that
  // news; made the same again, as an Undo makes it, it tells the delegate nothing new (review B1).
  const told: [string, Stored[]][] = [];
  for (const entry of together) {
    const [d] = entry[1] as [Stored, ...Stored[]];
    const withdrawn = ended
      ? []
      : await withdrawDelegationEnded(ctx.tx, scopeOf(ctx), {
          from: d.from_actor_id,
          to: d.to_actor_id,
        });
    if (!(await sameAsEnded(ctx, d, withdrawn))) told.push(entry);
  }
  if (told.length === 0) return;
  // Only the names the notices say: the delegators, whoever ended them, and their projects.
  const actors = await actorNames(ctx.tx, [
    ctx.actor.id,
    ...new Set(told.flatMap(([, group]) => group.map((g) => g.from_actor_id))),
  ]);
  const projectsNamed = await projectNames(ctx, [
    ...new Set(told.flatMap(([, group]) => group.map((g) => g.project_id))),
  ]);
  const endedBy =
    ended && made[0] && made[0].from_actor_id !== ctx.actor.id
      ? (actors[ctx.actor.id] ?? SOMEONE)
      : undefined;
  await createNotices(
    ctx.tx,
    scopeOf(ctx),
    told.map(([key, group]) => {
      const [d] = group as [Stored, ...Stored[]];
      const projects = [...new Set(group.map((g) => g.project_id))];
      const what = delegationNotice(
        {
          kinds: d.requirement_kinds,
          startsAt: new Date(d.starts_at),
          endsAt: new Date(d.ends_at),
          ...(d.time_zone ? { timeZone: d.time_zone } : {}),
        },
        {
          from: actors[d.from_actor_id] ?? SOMEONE,
          projects: projects.map((p) => projectsNamed[p] ?? "a project"),
          now: ctx.now,
          ended,
          endedBy,
        },
      );
      return {
        kind,
        // An end is keyed by its instant, so a second partial end of one group is told too (N2).
        key: noticeKey.delegation(kind, key, ended ? ctx.now : undefined),
        // Held for the Undo window of what ended it, and dropped at send if undone (review B1).
        ...(ended ? { sendAfter: new Date(ctx.now.getTime() + UNDO_HOLD_MS) } : {}),
        actorId: d.to_actor_id,
        // A group across projects belongs to none of them; one alone, to its project.
        projectId: projects.length === 1 ? (projects[0] as string) : null,
        caseId: null,
        assignmentId: null,
        detail: { by_actor_id: d.from_actor_id, what, delegation_id: d.id },
      };
    }),
  );
}

/** Whether `d` holds what one of the delegations `ids` held, through the same end: an Undo's. */
async function sameAsEnded(ctx: OperationContext, d: Stored, ids: string[]): Promise<boolean> {
  if (ids.length === 0) return false;
  const was = await rows<Stored>(
    ctx.tx,
    sql`SELECT ${columns} FROM delegations WHERE id = ANY(${uuidArray(ids)})`,
  );
  const same = (a: Stored) =>
    new Date(a.ends_at).getTime() === new Date(d.ends_at).getTime() &&
    [...a.requirement_kinds].sort().join() === [...d.requirement_kinds].sort().join();
  return was.some(same);
}

const listDelegations = implement(contracts.listDelegations, {
  scope: "handler",
  async handler(ctx, input) {
    const me = ctx.actor.id;
    const found = await idPage<Stored>(
      ctx.tx,
      input,
      contracts.listDelegations.name,
      sql`${columns} FROM delegations`,
      sql`${ctx.permissions.projectFilter("project.read")}
        AND (${input.project_id ?? null}::uuid IS NULL OR project_id = ${input.project_id ?? null}::uuid)
        AND (from_actor_id = ${me} OR to_actor_id = ${me} OR ${ctx.permissions.projectFilter(MANAGE)})`,
    );
    return { ...found, items: await shownRows(ctx, found.items) };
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
async function requireDelegate(ctx: OperationContext, projectId: string, actorId: string) {
  const name = await memberName(ctx, actorId);
  const held = (await effectivePermissions(ctx.tx, actorId)).project(projectId);
  if (held.has(readAllCases) && held.has("project.assignments.complete")) return;
  throw refused({
    code: "delegate-not-permitted",
    message: `${name} cannot decide for others in ${(await projectNames(ctx, [projectId]))[projectId] ?? "this project"}, since they cannot read every case there or decide.`,
  });
}

/** What is wrong with a delegation's end: none before its start, and none past five years on. */
const endProblem = (startsAt: Date, endsAt: Date): string | null => {
  if (endsAt <= startsAt) return "Choose a later end.";
  return endsAt > addCalendar(startsAt, 60, 0) ? "Choose an end within five years." : null;
};

type DelegationInput = Omit<z.output<typeof contracts.delegate.input>, "project_id">;

/**
 * Makes one delegation in `projectId` under `groupId` (null alone), each checked as `delegate`
 * checks it: the delegator may be another only for whoever manages the project's assignments, no
 * one names themselves, it starts no earlier than now and ends within five years of its start, and
 * the delegate reads every case there and decides.
 */
async function makeDelegation(
  ctx: OperationContext,
  projectId: string,
  input: DelegationInput,
  groupId: string | null,
): Promise<string> {
  const from = input.from_actor_id ?? ctx.actor.id;
  if (from !== ctx.actor.id) ctx.require(MANAGE, projectId);
  await requireDelegate(ctx, projectId, input.to_actor_id);
  const id = uuidv7();
  // In the order the product lists the kinds, so one delegation always reads the same.
  const kinds = delegableKinds.filter((k) => input.requirement_kinds.includes(k));
  const startsAt = startOf(ctx, input);
  const timeZone = input.time_zone ?? (await zoneOf(ctx, from));
  await ctx.tx.execute(
    sql`INSERT INTO delegations (id, organization_id, project_id, from_actor_id, to_actor_id, requirement_kinds, starts_at, ends_at, group_id, time_zone, created_at, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${projectId}, ${from}, ${input.to_actor_id}, ${textArray(kinds)},
                ${startsAt}, ${input.ends_at}, ${groupId}, ${timeZone}, ${ctx.now}, ${ctx.actor.id})`,
  );
  await record(
    ctx,
    "delegation.created",
    { id, project_id: projectId, from_actor_id: from, to_actor_id: input.to_actor_id },
    {
      requirement_kinds: kinds,
      starts_at: startsAt.toISOString(),
      ends_at: input.ends_at.toISOString(),
      ...(groupId ? { group_id: groupId } : {}),
      ...(timeZone ? { time_zone: timeZone } : {}),
      ...(input.reason ? { reason: input.reason } : {}),
    },
  );
  return id;
}

/** The time zone a member's browser reported, in which their days are named; null when none has. */
async function zoneOf(ctx: OperationContext, actorId: string): Promise<string | null> {
  const found = await one<{ time_zone: string | null }>(
    ctx.tx,
    sql`SELECT time_zone FROM members WHERE actor_id = ${actorId}`,
  );
  return found?.time_zone ?? null;
}

/** A delegation never starts before it is made, so a read as of an earlier instant never sees it hold. */
const startOf = (ctx: OperationContext, input: DelegationInput) =>
  input.starts_at && input.starts_at > ctx.now ? input.starts_at : ctx.now;

/** What is wrong with the people and the period, before any project is read: at their fields. */
async function checkDelegation(ctx: OperationContext, input: DelegationInput) {
  const from = input.from_actor_id ?? ctx.actor.id;
  // No one names themselves delegate, of their own delegation or of one they make for another.
  if (input.to_actor_id === from || input.to_actor_id === ctx.actor.id)
    throw invalidFields([{ path: ["to_actor_id"], message: "Choose someone else." }]);
  const problem = endProblem(startOf(ctx, input), input.ends_at);
  if (problem) throw invalidFields([{ path: ["ends_at"], message: problem }]);
  if (from !== ctx.actor.id) await memberName(ctx, from);
}

const delegate = implement(contracts.delegate, {
  scope: "project",
  async handler(ctx, { project_id, ...input }) {
    await checkDelegation(ctx, input);
    const id = await makeDelegation(ctx, project_id, input, null);
    await tellDelegates(ctx, [await storedById(ctx, id)]);
    return shownById(ctx, id);
  },
});

/**
 * One delegation in each project named, all or none, under one group (wave 7, SA-6): a leave
 * across projects, revoked together. Each project is checked as `delegate` checks one, and an
 * archived one refuses them all.
 */
const delegateAcrossProjects = implement(contracts.delegateAcrossProjects, {
  scope: "handler",
  async handler(ctx, { project_ids, ...input }) {
    await checkDelegation(ctx, input);
    // One's own decisions are handed over only where one decides; another's, by whoever manages
    // assignments there, which `makeDelegation` requires (eow-c C23), as an Undo of ending
    // someone's leave sends them again.
    const own = (input.from_actor_id ?? ctx.actor.id) === ctx.actor.id;
    for (const projectId of project_ids) {
      ctx.require(own ? "project.assignments.complete" : MANAGE, projectId);
      const project = await one<{ name: string; archived_at: Date | null }>(
        ctx.tx,
        sql`SELECT name, archived_at FROM projects WHERE id = ${projectId}`,
      );
      if (!project) throw notFound("That project was not found.");
      if (project.archived_at)
        throw refused({
          code: "project-archived",
          message: `${project.name} is archived, so no one delegates in it.`,
        });
    }
    const groupId = uuidv7();
    const ids: string[] = [];
    for (const projectId of project_ids)
      ids.push(await makeDelegation(ctx, projectId, input, groupId));
    const made = await rows<Stored>(
      ctx.tx,
      sql`SELECT ${columns} FROM delegations WHERE id = ANY(${uuidArray(ids)}) ORDER BY id`,
    );
    await tellDelegates(ctx, made);
    return { items: await shownRows(ctx, made) };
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
    // Made together, they end together: every one of the group the caller may end.
    const together = row.group_id
      ? await rows<Stored>(
          ctx.tx,
          sql`SELECT ${columns} FROM delegations WHERE group_id = ${row.group_id} AND revoked_at IS NULL`,
        )
      : [row];
    // Those still holding, whose delegate is told the person is back, and those waiting to, whose
    // delegate is told they are called off.
    const back: Stored[] = [];
    const calledOff: Stored[] = [];
    for (const d of together.filter((d) => mayChange(ctx, d))) {
      const revoked = await one(
        ctx.tx,
        sql`UPDATE delegations SET revoked_at = ${ctx.now} WHERE id = ${d.id} AND revoked_at IS NULL RETURNING id`,
      );
      if (!revoked) continue;
      await record(ctx, "delegation.revoked", d, input.reason ? { reason: input.reason } : {});
      const was = standingOf(d, ctx.now);
      if (was === "in_force") back.push(d);
      if (was === "scheduled") calledOff.push(d);
    }
    await tellDelegates(ctx, back, "back");
    await tellDelegates(ctx, calledOff, "called_off");
    return shownById(ctx, row.id);
  },
});

export const delegationOperations = [
  listDelegations,
  delegate,
  delegateAcrossProjects,
  revokeDelegation,
];
