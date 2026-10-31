import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { uuidv7 } from "@ofrecord/db/ids";
import { ACCESS_CODE_TRIES, accessCode, caseLabel, jobFailure, SOMEONE } from "@ofrecord/engine";
import * as contracts from "@ofrecord/schemas/contracts/assignments";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import type { ResolvedLink } from "../auth/magic-links.ts";
import {
  ACCESS_CODE_ASK_JOB,
  accessCodeStates,
  askKey,
  type CodeRow,
  codeLockedId,
  codeNeededId,
  currentCode,
  maySetCode,
  requiresAccessCode,
} from "../cases/access-codes.ts";
import { loadRequirementSpec } from "../cases/catalog.ts";
import { loadCase } from "../cases/load-state.ts";
import { starterIdOf } from "../cases/starter.ts";
import { notFound, notPermitted } from "../errors.ts";
import { defineJobKind } from "../jobs/define.ts";
import { windowLimiter } from "../limiter.ts";
import { inviterOf } from "../members.ts";
import {
  type AckCase,
  ackAssignees,
  ackCase,
  completeTask,
  raiseAcknowledgement,
} from "../notifications/acknowledge.ts";
import { createNotice, type NoticeKind, noticeKey } from "../notifications/index.ts";
import { asSystem as asSystemTx, holds } from "../permissions.ts";
import { refuseArchived } from "../projects.ts";
import { runAs } from "../registry/context.ts";
import { implement, type OperationContext, type ServiceDeps } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";

/**
 * The access code (wave 7; DECISIONS.md, outside participants get an access-code level of identity
 * proof; docs/security.md, the access code), DocuSign's second level of recipient authentication:
 * a Requirement asking the people invited for a party may ask for a code, which the person who
 * started the case or whoever manages the Project's assignments sets and gives them another way,
 * since OfRecord never sends it. Only its scrypt hash with its own salt is kept, one current row
 * per Case and participant. The emailed page asks for it before showing the ask; a right code
 * gives the browser a proof of that row, which every post checks again under the Case lock
 * (`checkMagicLink`); each wrong try counts under the row's lock, compared in constant time, and the
 * fifth locks it, holds the ask, and raises an acknowledgement on the case to whoever set it. A new
 * code replaces the row, so no earlier proof opens anything. The code is never logged, audited,
 * answered, or kept in a form.
 */

const derive = promisify(scrypt) as (code: string, salt: Buffer, length: number) => Promise<Buffer>;
const KEY_LENGTH = 32;
const b64 = (b: Buffer) => b.toString("base64url");

/** A code as typed, as its contract reads it: no spaces or dashes, any case. */
const normalized = (code: string) => code.replace(/[\s-]/g, "").toUpperCase();

/** `scrypt$<salt>$<hash>`: the code's hash with a salt of its own. */
async function hashCode(code: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${b64(salt)}$${b64(await derive(normalized(code), salt, KEY_LENGTH))}`;
}

/** Whether `code` is the one `stored` hashes, compared in constant time; a malformed row matches nothing. */
async function matches(code: string, stored: string): Promise<boolean> {
  const [scheme, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "base64url");
  if (want.length !== KEY_LENGTH) return false;
  const got = await derive(
    normalized(code).slice(0, 200),
    Buffer.from(salt, "base64url"),
    KEY_LENGTH,
  );
  return timingSafeEqual(got, want);
}

/** The link's Requirement as the case holds it. */
const linkSpec = async (tx: Tx, assignmentId: string) => {
  const row = await one<{ case_requirement_id: string }>(
    tx,
    sql`SELECT case_requirement_id FROM assignments WHERE id = ${assignmentId}`,
  );
  return row ? loadRequirementSpec(tx, row.case_requirement_id) : undefined;
};

/** Where a participant's page stands on the access code: none asked, proven, or what to show. */
export type AccessGate =
  | { state: "open" }
  | { state: "proven"; proof: string }
  | {
      state: "ask" | "unset" | "locked";
      organization: string;
      recipient: string;
      inviter: string | null;
      /** Tries left before the code locks. */
      left: number;
      /** Too many tries at once from this link: nothing was checked, and it waits a minute. */
      wait?: true;
    };

/** The participant's System session, as their link's page and commands run under (2). */
const asSystem =
  (deps: ServiceDeps, link: ResolvedLink, operation: string) =>
  <T>(fn: (ctx: OperationContext) => Promise<T>) =>
    runAs(
      deps,
      {
        session: link.session,
        actor: { id: link.session.actorId ?? "", kind: "system", displayName: "OfRecord" },
        channel: "email",
      },
      operation,
      fn,
    );

/**
 * `fn` under the participant's System session where their link's Requirement asks for an access
 * code; open for a Member's link or a Requirement that asks for none.
 */
const whereAsked = async (
  deps: ServiceDeps,
  link: ResolvedLink,
  fn: (ctx: OperationContext) => Promise<AccessGate>,
): Promise<AccessGate> => {
  if (link.actor.kind !== "external_participant") return { state: "open" };
  return asSystem(
    deps,
    link,
    "email-access-code",
  )(async (ctx) =>
    requiresAccessCode(await linkSpec(ctx.tx, link.assignmentId)) ? fn(ctx) : { state: "open" },
  );
};

const gateOf = async (
  ctx: OperationContext,
  link: ResolvedLink,
  row: CodeRow | undefined,
  proof: string | undefined,
): Promise<AccessGate> => {
  if (row && !row.locked_at && proof === row.id) return { state: "proven", proof };
  const inviter = await inviterOf(ctx.tx, link.actor.id);
  return {
    state: !row ? "unset" : row.locked_at ? "locked" : "ask",
    organization: link.organization.name,
    recipient: link.actor.displayName,
    inviter: inviter?.display_name ?? null,
    left: row ? Math.max(0, ACCESS_CODE_TRIES - row.failed_attempts) : ACCESS_CODE_TRIES,
  };
};

/**
 * The access code's gate on a participant's page: open where the Requirement asks for none, or the
 * link is a Member's; proven while the browser's proof names the current, unlocked code; else what
 * the page shows in place of the ask. Reads only.
 */
export const accessCodeGate = (
  deps: ServiceDeps,
  link: ResolvedLink,
  proof: string | undefined,
): Promise<AccessGate> =>
  whereAsked(deps, link, async (ctx) =>
    gateOf(ctx, link, await currentCode(ctx.tx, link.caseId, link.actor.id), proof),
  );

/** Code tries from one link at most ten a minute, apart from the five wrong ones a code takes. */
const codeTries = windowLimiter(10, 60_000);

/**
 * A code typed on a participant's page. Right, the browser's proof of the current row; wrong, the try counted and audited, and the fifth locks the code, audits the
 * lock, and raises an acknowledgement on the case. Committed either way, so a wrong try always
 * counts. Never audits, logs, or answers the code.
 */
export async function tryAccessCode(
  deps: ServiceDeps,
  link: ResolvedLink,
  code: string,
): Promise<AccessGate> {
  return whereAsked(deps, link, async (ctx) => {
    const row = await currentCode(ctx.tx, link.caseId, link.actor.id, true);
    if (!row || row.locked_at) return gateOf(ctx, link, row, undefined);
    // A burst is slowed before it is checked or counted, so no one can lock a code in a second.
    if (codeTries.slowed(link.id, ctx.now))
      return { ...(await gateOf(ctx, link, row, undefined)), wait: true };
    codeTries.count(link.id, ctx.now);
    const subject = {
      actorId: null,
      channel: "email",
      subjectKind: "access_code",
      subjectId: row.id,
      affected: { actorId: link.actor.id },
    } as const;
    if (await matches(code, row.code_hash)) {
      // A right code clears no wrong try: the count is the code's, reset only by a new one.
      await audit(ctx.tx, scopeOf(ctx), {
        ...subject,
        kind: "access_code.entered",
        detail: { recipient_actor_id: link.actor.id, case_id: link.caseId },
      });
      return { state: "proven", proof: row.id };
    }
    const failed = row.failed_attempts + 1;
    const locked = failed >= ACCESS_CODE_TRIES ? ctx.now : null;
    await ctx.tx.execute(
      sql`UPDATE access_codes SET failed_attempts = ${failed}, locked_at = ${locked} WHERE id = ${row.id}`,
    );
    await audit(ctx.tx, scopeOf(ctx), {
      ...subject,
      kind: locked ? "access_code.locked" : "access_code.failed",
      detail: { recipient_actor_id: link.actor.id, case_id: link.caseId, failed_attempts: failed },
    });
    if (locked) await raiseLocked(ctx, link, row);
    return gateOf(ctx, link, { ...row, failed_attempts: failed, locked_at: locked }, undefined);
  });
}

/** Whether `actorId` may set a code on the case: the person it is for, or a manager of its assignments. */
const maySet = async (ctx: OperationContext, c: AckCase, actorId: string) =>
  actorId === starterIdOf(c) ||
  (await holds(ctx.tx, actorId, "project.assignments.manage", c.project_id));

/**
 * Tells of a lock at once, as a delivery failure is told: a task on the case to set a new code,
 * which only a new code completes, to whoever set the code while they can complete it, else the
 * person the case is for, else whoever manages its assignments (`ackAssignees`).
 */
async function raiseLocked(ctx: OperationContext, link: ResolvedLink, row: CodeRow) {
  const c = await ackCase(ctx, link.caseId);
  if (!c) return;
  const person = link.actor.displayName;
  await raiseAcknowledgement(ctx, c, {
    id: codeLockedId(row.id),
    name: accessCode.lockedTitle(person),
    description: `${accessCode.lockedSentence(person)} ${accessCode.heldAgain(person)}`,
    reason: accessCode.lockedSentence(person),
    // Whoever set it is asked first only while they may still set one (`maySetCode`).
    to: await ackAssignees(
      ctx,
      c,
      (await maySet(ctx, c, row.created_by_actor_id)) ? { first: row.created_by_actor_id } : {},
    ),
    completedBy: { setAccessCode: link.actor.id },
  });
}

/**
 * An ask held for its access code (`notifications/index.ts`, `sendToParticipant`): tells the person
 * the case is for, else whoever manages it, at once, by a task on the case that setting the code
 * completes (`completedBy`), once per participant until a code is set.
 */
async function askForCode(
  ctx: OperationContext,
  input: { caseId: string; actorId: string; person: string },
): Promise<void> {
  const c = await ackCase(ctx, input.caseId);
  if (!c) return;
  await raiseAcknowledgement(ctx, c, {
    id: codeNeededId(input.actorId),
    name: accessCode.neededTitle(input.person),
    description: accessCode.needed(input.person),
    reason: accessCode.neededSentence(input.person),
    to: await ackAssignees(ctx, c),
    completedBy: { setAccessCode: input.actorId },
  });
}

/**
 * Asks for a participant's code once an ask of theirs waits for it, unless a code was set meanwhile
 * (`sendToParticipant` queues it, which may not raise it itself).
 */
export const askForCodeJob = defineJobKind({
  name: ACCESS_CODE_ASK_JOB,
  payload: z.object({ case_id: z.string(), actor_id: z.string() }),
  key: (p) => askKey(p.case_id, p.actor_id),
  maxAttempts: 5,
  leaseSeconds: 60,
  // An ask still held when this fails is raised to a person, so its email is not left waiting unseen.
  async failure(ctx, job) {
    const found = await one<{ number: number }>(
      ctx.tx,
      sql`SELECT number FROM cases WHERE id = ${job.payload.case_id}`,
    );
    const n = found ? caseLabel(found.number) : "a case";
    return {
      title: jobFailure.name("Access code request", n),
      what: `ask for an access code on ${n}`,
      caseId: job.payload.case_id,
    };
  },
  async handler(ctx, job) {
    const { case_id: caseId, actor_id: actorId } = job.payload;
    if (await currentCode(ctx.tx, caseId, actorId)) return;
    const person = await one<{ display_name: string }>(
      ctx.tx,
      sql`SELECT display_name FROM actors WHERE id = ${actorId}`,
    );
    await askForCode(ctx, { caseId, actorId, person: person?.display_name ?? SOMEONE });
  },
});

/**
 * Sends again each ask of the participant's on the case that waited for its code, as its own kind
 * with a new link, through the notice path send-again uses, once per held notice.
 */
async function releaseHeld(ctx: OperationContext, caseId: string, actorId: string) {
  // A notice is its recipient's to read, so the System reads and queues what waited.
  await asSystemTx(ctx.tx, ctx.session, async (tx, system) => {
    const held = await rows<{
      id: string;
      kind: string;
      project_id: string;
      assignment_id: string;
      detail: Record<string, unknown>;
    }>(
      tx,
      sql`SELECT n.id, n.kind, n.project_id, n.assignment_id, n.detail FROM notifications n
            JOIN assignments a ON a.id = n.assignment_id
           WHERE n.case_id = ${caseId} AND n.actor_id = ${actorId}
             AND n.drop_reason = 'access_code_unset' AND a.status = 'open'
           ORDER BY n.created_at, n.id`,
    );
    const scope = { organizationId: ctx.session.organizationId, actorId: system.id, now: ctx.now };
    for (const n of held)
      await createNotice(tx, scope, {
        kind: n.kind as NoticeKind,
        key: noticeKey.accessCodeReleased(n.id),
        actorId,
        projectId: n.project_id,
        caseId,
        assignmentId: n.assignment_id,
        detail: { ...n.detail, released_from: n.id },
      });
  });
}

const setAccessCode = implement(contracts.setAccessCode, {
  scope: "project",
  async handler(ctx, input) {
    // Under the case's lock, as its commands run: a code is set once at a time on a case.
    await ctx.tx.execute(
      sql`SELECT 1 FROM cases WHERE id = ${input.case_id} AND project_id = ${input.project_id} FOR NO KEY UPDATE`,
    );
    const loaded = await loadCase(ctx, { caseId: input.case_id, projectId: input.project_id });
    const c = loaded.row;
    if (!maySetCode(ctx, c))
      throw notPermitted(
        "Only the person the case is for or whoever manages its assignments sets an access code.",
      );
    await refuseArchived(ctx.tx, c.project_id);
    if (!(await accessCodeStates(ctx, loaded)).some((s) => s.actor_id === input.actor_id))
      throw notFound("That person is not asked for an access code on this case.");
    const before = await currentCode(ctx.tx, c.id, input.actor_id, true);
    if (before)
      await ctx.tx.execute(
        sql`UPDATE access_codes SET replaced_at = ${ctx.now} WHERE id = ${before.id}`,
      );
    const id = uuidv7();
    await ctx.tx.execute(
      sql`INSERT INTO access_codes (id, organization_id, project_id, case_id, actor_id, code_hash, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${c.project_id}, ${c.id}, ${input.actor_id}, ${await hashCode(input.code)}, ${ctx.actor.id})`,
    );
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "access_code.set",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "access_code",
      subjectId: id,
      affected: { actorId: input.actor_id },
      detail: { case_id: c.id, recipient_actor_id: input.actor_id, replaced: before !== undefined },
    });
    // What waited for the code goes now.
    await releaseHeld(ctx, c.id, input.actor_id);
    // The task that asked for this code is done, and so is a locked code's.
    const ack = await ackCase(ctx, c.id);
    for (const done of [codeNeededId(input.actor_id), ...(before ? [codeLockedId(before.id)] : [])])
      if (ack) await completeTask(ctx, ack, { id: done, reason: accessCode.setSentence });
    const now = (await accessCodeStates(ctx, await loadCase(ctx, { caseId: c.id }))).find(
      (s) => s.actor_id === input.actor_id,
    );
    if (!now) throw notFound("That person is not asked for an access code on this case.");
    return now;
  },
});

export const accessCodeOperations = [setAccessCode];
