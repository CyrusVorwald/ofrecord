import { cantDo } from "@ofrecord/engine";
import type { CommentRow } from "@ofrecord/schemas";
import { mentionMarkdown } from "@ofrecord/schemas/comment-text";
import * as contracts from "@ofrecord/schemas/contracts/collaboration";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { checkMagicLink, type ResolvedLink } from "../auth/magic-links.ts";
import { loadRequirementSpec } from "../cases/catalog.ts";
import { caseReaders } from "../cases/eligibility.ts";
import { createComment } from "../comments/index.ts";
import { invalid, invalidRequest, notPermitted, plainParse } from "../errors.ts";
import { windowLimiter } from "../limiter.ts";
import { ackAssignees, ackCase, raiseAcknowledgement } from "../notifications/acknowledge.ts";
import { caseRecipients } from "../notifications/raise.ts";
import { runAs } from "../registry/context.ts";
import type { CallerContext, OperationContext, ServiceDeps } from "../registry/definition.ts";
import { one, rows } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/** Only a person in the organization comments; a participant's channel is their Decision's reason (2). */
const refuseParticipant = (link: ResolvedLink) => {
  if (link.actor.kind === "external_participant") {
    throw notPermitted("Only people in the organization comment. Add a reason when you submit.");
  }
};

/**
 * Whoever manages the case for the person a link asks (DECISIONS.md, from an emailed page a person
 * may say "I can't do this"): the person who started it while they are an active Member and not
 * the one asked, else whoever manages the Project's assignments, as a raised acknowledgement is
 * assigned (`caseRecipients`), of them those who may read the case, so a mention of each is kept.
 * Sorted by name; empty when no one is left.
 */
export async function caseManagersFor(
  ctx: OperationContext,
  link: Pick<ResolvedLink, "caseId" | "actor">,
): Promise<{ actorId: string; name: string }[]> {
  const c = await ackCase(ctx, link.caseId);
  if (!c) return [];
  const { recipients } = await caseRecipients(ctx, c, link.actor.id);
  const ids = recipients.map((r) => r.actor_id);
  if (!ids.length) return [];
  const readers = await rows<{ actor_id: string; display_name: string }>(
    ctx.tx,
    sql`SELECT r.actor_id, r.display_name FROM ${caseReaders(link.caseId)} WHERE r.actor_id = ANY(${uuidArray(ids)})`,
  );
  return readers
    .map((r) => ({ actorId: r.actor_id, name: r.display_name }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The name of the Requirement a link asks for, in the version the case runs or as it was added. */
async function requirementName(ctx: OperationContext, link: ResolvedLink): Promise<string> {
  const row = await one<{ case_requirement_id: string }>(
    ctx.tx,
    sql`SELECT case_requirement_id FROM assignments WHERE id = ${link.assignmentId}`,
  );
  const spec = row && (await loadRequirementSpec(ctx.tx, row.case_requirement_id));
  return spec?.name ?? link.requirementId;
}

/**
 * "I can't do this" from a Member's emailed page (DECISIONS.md, from an emailed page a person may
 * say "I can't do this"; docs/api-surface.md, Emailed pages): a top-level comment that mentions
 * whoever manages the case and says why, under the link's comment rule, so the link stays unused,
 * `project.write` is needed, and so is a sign-in the Requirement needs. Nothing else changes: the
 * person stays asked. Reassigning needs their own sign-in, so a forwarded link never moves the
 * decision. Answers who was told.
 */
/** "I can't do this" from one link at most three times an hour, so a link cannot flood a case. */
const cantPosts = windowLimiter(3, 60 * 60_000);

export async function emailCantDo(
  executor: ServiceDeps,
  link: ResolvedLink,
  input: { signedInAs?: string; reason: string },
): Promise<{ told: string[] }> {
  refuseParticipant(link);
  const reason = input.reason.replace(/\r\n?/g, "\n").trim();
  const caller: CallerContext = { session: link.session, actor: link.actor, channel: "email" };
  return runAs(executor, caller, "email-cant-do", async (ctx) => {
    await checkMagicLink(ctx, link, input.signedInAs);
    if (!reason) throw invalid(cantDo.reasonMissing);
    if (cantPosts.slowed(link.id, ctx.now)) throw invalid(cantDo.tooMany);
    cantPosts.count(link.id, ctx.now);
    const told = await caseManagersFor(ctx, link);
    if (!told.length) throw invalid("No one manages this case to tell. Sign in to reassign it.");
    const requirement = await requirementName(ctx, link);
    const mentions = told.map((t) => mentionMarkdown(t.name, t.actorId)).join(" ");
    const body = `${mentions} ${cantDo.comment(requirement, reason)}`;
    const parsed = contracts.createComment.input.safeParse(
      { case_id: link.caseId, body },
      plainParse,
    );
    if (!parsed.success) throw invalidRequest(parsed.error, contracts.createComment.input);
    const comment = await createComment.handler(ctx, parsed.data);
    // A mention may wait for the daily summary; the acknowledgement is sent at once (DocuSign tells
    // the sender of a decline at once), and waits in My work until someone acts.
    const c = await ackCase(ctx, link.caseId);
    if (c)
      await raiseAcknowledgement(ctx, c, {
        id: `cant-${comment.id}`,
        name: cantDo.title(link.actor.displayName, requirement),
        description: `${cantDo.comment(requirement, reason)} ${cantDo.acknowledge}`.slice(0, 2000),
        reason: cantDo.comment(requirement, reason).slice(0, 1000),
        to: await ackAssignees(ctx, c, { skip: link.actor.id }),
      });
    return { told: told.map((t) => t.name) };
  });
}

export async function emailComment(
  executor: ServiceDeps,
  link: ResolvedLink,
  input: { signedInAs?: string; body: string },
): Promise<z.output<typeof CommentRow>> {
  // Comments have no Requirement scope, so a participant's one channel is their Decision's reason (2).
  refuseParticipant(link);
  const caller: CallerContext = { session: link.session, actor: link.actor, channel: "email" };
  return runAs(executor, caller, "email-comment", async (ctx) => {
    await checkMagicLink(ctx, link, input.signedInAs);
    const parsed = contracts.createComment.input.safeParse(
      { case_id: link.caseId, body: input.body },
      plainParse,
    );
    if (!parsed.success) throw invalidRequest(parsed.error, contracts.createComment.input);
    return createComment.handler(ctx, parsed.data);
  });
}
