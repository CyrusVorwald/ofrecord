import { cantDo, evaluate, SOMEONE, stepAside } from "@ofrecord/engine";
import type { CommentRow } from "@ofrecord/schemas";
import { mentionMarkdown } from "@ofrecord/schemas/comment-text";
import * as contracts from "@ofrecord/schemas/contracts/collaboration";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { checkMagicLink, type ResolvedLink } from "../auth/magic-links.ts";
import { loadRequirementSpec } from "../cases/catalog.ts";
import { caseCommands, runCaseCommand } from "../cases/command.ts";
import { caseReaders } from "../cases/eligibility.ts";
import { loadCase } from "../cases/load-state.ts";
import { readCaseHeading } from "../cases/summary.ts";
import { createComment } from "../comments/index.ts";
import { invalid, invalidRequest, notPermitted, plainParse } from "../errors.ts";
import { windowLimiter } from "../limiter.ts";
import { activeMembers } from "../members.ts";
import { ackAssignees, ackCase, raiseAcknowledgement } from "../notifications/acknowledge.ts";
import { activeGrants } from "../permissions.ts";
import { runAs } from "../registry/context.ts";
import type { CallerContext, OperationContext, ServiceDeps } from "../registry/definition.ts";
import { one, rows } from "../session/index.ts";
import { cantId } from "./cant-id.ts";

/** Only a person in the organization comments; a participant's channel is their Decision's reason (2). */
const refuseParticipant = (link: ResolvedLink) => {
  if (link.actor.kind === "external_participant") {
    throw notPermitted("Only people in the organization comment. Add a reason when you submit.");
  }
};

/**
 * Who may reassign the Requirement a link asks for (wave 7, outside O25): the active Members holding
 * `project.assignments.manage` in its Project or across the Organization, as the engine's reassign
 * needs, less the person asked, of them those who may read the case, so a mention of each is kept.
 * Not the case's starter as such: a requester may not reassign an approval. Sorted by name; empty
 * when no one is left.
 */
async function caseManagersFor(
  ctx: OperationContext,
  link: Pick<ResolvedLink, "caseId" | "actor" | "projectId">,
): Promise<{ actorId: string; name: string; completes: boolean }[]> {
  const found = await rows<{ actor_id: string; display_name: string; completes: boolean }>(
    ctx.tx,
    sql`SELECT r.actor_id, r.display_name,
               bool_or('project.assignments.complete' = ANY(g.permissions)) AS completes
          FROM ${caseReaders(link.caseId)}
          JOIN ${activeGrants} ON g.actor_id = r.actor_id
         WHERE (g.project_id IS NULL OR g.project_id = ${link.projectId}) AND r.actor_id <> ${link.actor.id}
           AND EXISTS (SELECT 1 FROM members m WHERE m.actor_id = r.actor_id AND m.status = 'active')
         GROUP BY r.actor_id, r.display_name
        HAVING bool_or('project.assignments.manage' = ANY(g.permissions))`,
  );
  return found
    .map((r) => ({ actorId: r.actor_id, name: r.display_name, completes: r.completes }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * Who "Can't do this?" tells at once (wave 7, review S2): those who may reassign it and can be
 * given an acknowledgement, else, when none of them can, whoever a raised acknowledgement goes to
 * on the case (`ackAssignees`), so the page never says someone was told whom nothing reached.
 * Empty when no one can be.
 */
export async function cantRecipients(
  ctx: OperationContext,
  link: Pick<ResolvedLink, "caseId" | "actor" | "projectId">,
): Promise<{ actorId: string; name: string }[]> {
  const managers = (await caseManagersFor(ctx, link)).filter((m) => m.completes);
  if (managers.length) return managers.map(({ actorId, name }) => ({ actorId, name }));
  const c = await ackCase(ctx, link.caseId);
  const fallback = c ? await ackAssignees(ctx, c, { skip: link.actor.id }) : [];
  return fallback.map((r) => ({ actorId: r.actor_id, name: r.display_name }));
}

/** The Requirement a link asks for, in the version the case runs or as it was added: its name and kind. */
async function requirementOf(ctx: OperationContext, link: ResolvedLink) {
  const row = await one<{ case_requirement_id: string }>(
    ctx.tx,
    sql`SELECT case_requirement_id FROM assignments WHERE id = ${link.assignmentId}`,
  );
  const spec = row && (await loadRequirementSpec(ctx.tx, row.case_requirement_id));
  return {
    row: row?.case_requirement_id,
    name: spec?.name ?? link.requirementId,
    kind: spec?.kind ?? "approval",
  };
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
    const told = await cantRecipients(ctx, link);
    if (!told.length) throw invalid("No one manages this case to tell. Sign in to reassign it.");
    const requirement = await requirementOf(ctx, link);
    const mentions = told.map((t) => mentionMarkdown(t.name, t.actorId)).join(" ");
    const body = `${mentions} ${cantDo.comment(requirement.name, reason)}`;
    const parsed = contracts.createComment.input.safeParse(
      { case_id: link.caseId, body },
      plainParse,
    );
    if (!parsed.success) throw invalidRequest(parsed.error, contracts.createComment.input);
    const comment = await createComment.handler(ctx, parsed.data);
    // A mention may wait for the daily summary; the acknowledgement is sent at once (DocuSign tells
    // the sender of a decline at once), and waits in My work until someone acts. It goes to those
    // who may reassign, and its notice's button opens the reassignment through sign-in.
    const c = await ackCase(ctx, link.caseId);
    if (c && requirement.row) {
      const heading = await readCaseHeading(ctx.tx, link.caseId);
      const title = cantDo.title(link.actor.displayName, requirement.kind, heading.title);
      const said = cantDo.said(title, reason);
      const to = await activeMembers(
        ctx.tx,
        told.map((t) => t.actorId),
      );
      await raiseAcknowledgement(ctx, c, {
        id: cantId(requirement.row, comment.id),
        name: title.slice(0, 200),
        description: `${said} ${cantDo.acknowledge}`.slice(0, 2000),
        reason: said.slice(0, 1000),
        to,
      });
    }
    return { told: told.map((t) => t.name) };
  });
}

/**
 * Step aside from a Member's emailed page (wave 7, outside O25; review S1, N7): the person leaves the
 * Requirement to the others it asks, who are told at once, and a reason given is their comment on
 * the case, both in one transaction, so a refused step aside leaves no comment saying it happened.
 * The link is checked, not used; it stops by itself as the person's Assignment closes. Answers who
 * is asked now, read after the command.
 */
export async function emailStepAside(
  executor: ServiceDeps,
  link: ResolvedLink,
  input: { signedInAs?: string; reason: string },
): Promise<{ asked: string[] }> {
  refuseParticipant(link);
  const reason = input.reason.replace(/\r\n?/g, "\n").trim();
  const caller: CallerContext = { session: link.session, actor: link.actor, channel: "email" };
  return runAs(executor, caller, "email-step-aside", async (ctx) => {
    await checkMagicLink(ctx, link, input.signedInAs);
    await runCaseCommand(ctx, caseCommands["claim-assignment"], {
      projectId: link.projectId,
      caseId: link.caseId,
      body: { requirement_id: link.requirementId, aside: true },
    });
    if (reason) {
      const requirement = await requirementOf(ctx, link);
      const parsed = contracts.createComment.input.safeParse(
        { case_id: link.caseId, body: stepAside.comment(requirement.name, reason) },
        plainParse,
      );
      if (!parsed.success) throw invalidRequest(parsed.error, contracts.createComment.input);
      await createComment.handler(ctx, parsed.data);
    }
    const loaded = await loadCase(ctx, { caseId: link.caseId, projectId: link.projectId });
    const now = evaluate(loaded.state, ctx.now).requirements.find(
      (r) => r.id === link.requirementId,
    );
    return {
      asked: (now?.waitingOn ?? []).map((id) => loaded.state.names.actors[id] ?? SOMEONE),
    };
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
