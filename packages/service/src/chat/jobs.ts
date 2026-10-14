import { uuidv7 } from "@ofrecord/db/ids";
import { approvalCard, decisionSentence } from "@ofrecord/engine";
import { type ChatConversation, type ChatMessageRef, isPortError } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import { requiresSignIn } from "../cases/sign-in.ts";
import { isServiceError } from "../errors.ts";
import { defineJobKind } from "../jobs/define.ts";
import type { WorkerView } from "../jobs/worker.ts";
import { actorNames } from "../members.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { identityById, identityOfActor } from "./identities.ts";
import { CHAT_DECIDE_JOB, CHAT_POST_JOB, CHAT_SYNC_JOB, queueCardSync, syncKey } from "./queue.ts";
import { renderCurrent } from "./render.ts";
import {
  addressedCard,
  type CardRow,
  type ChatDeps,
  cardById,
  cardColumns,
  renderOpen,
} from "./view.ts";

/** The chat core's view of a worker: its deps with the registry, which every chat job needs. */
function chatDeps(worker: WorkerView): ChatDeps {
  if (!worker.execute) throw new Error("This worker cannot run registry operations.");
  return { ...worker.deps, execute: worker.execute };
}

/** Moves a copy still being recorded to where its job left it, and queues its rewrite. */
async function settle(
  ctx: OperationContext,
  card: Pick<CardRow, "id" | "case_id">,
  to: { state: "open" | "refused" | "failed"; line: string },
): Promise<void> {
  await ctx.tx.execute(
    sql`UPDATE chat_cards SET state = ${to.state}, line = ${to.line}, revision = revision + 1
         WHERE id = ${card.id} AND state = 'recording'`,
  );
  await queueCardSync(ctx.tx, scopeOf(ctx), card.case_id);
}

/**
 * The decision a press asked for (ADR 0014, section 4, core 4): `decide` through the registry as
 * the person, on channel `teams`, under the Case lock with the engine's checks at this moment, at
 * the version and with the Evidence the pressed button carried, the ones that drawing showed (a
 * refresh on another device never moves them), keyed by the press so a retry records nothing twice. The press is the person's own act, as on the emailed page. A connected identity counts as
 * an emailed link does, so where the Requirement or the profile asks for sign-in, only a
 * same-tenant Entra account decides here. A refusal keeps the engine's sentence on the copy; a
 * changed Case shows the copy again as it now stands and says so; a job out of attempts says
 * OfRecord could not record it. Never optimistic: the copy reads "Recording your decision…" until
 * one of these, and the decision's own commit queues the rewrite of every copy.
 */
export const chatDecide = defineJobKind({
  name: CHAT_DECIDE_JOB,
  payload: z.object({
    card_id: z.string(),
    interaction_id: z.string(),
    outcome: z.string(),
    /** The version and Evidence the pressed drawing showed, from its button, never the row's. */
    version: z.number().int().nonnegative(),
    evidence_ids: z.array(z.string()),
  }),
  key: (p) => `chat-decide:${p.interaction_id}:${p.card_id}`,
  maxAttempts: 4,
  leaseSeconds: 60,
  async perform(job, worker) {
    const deps = chatDeps(worker);
    const { card_id, interaction_id, outcome, version, evidence_ids } = job.payload;
    const found = await worker.transaction(async (ctx) => {
      const card = await cardById(ctx.tx, card_id, true);
      if (card?.state !== "recording") return undefined;
      const identity = await identityById(ctx.tx, card.chat_identity_id);
      const addressed = await addressedCard(ctx.tx, ctx.publicUrl, card);
      const refused =
        !identity || identity.revoked_at || !addressed
          ? approvalCard.notConnected
          : requiresSignIn(ctx.defaults, addressed.spec) && identity.basis !== "entra_same_tenant"
            ? approvalCard.signIn
            : undefined;
      if (refused) await settle(ctx, card, { state: "refused", line: refused });
      return refused || !identity || !addressed ? undefined : { card, identity, addressed };
    });
    if (!found) return;
    const { card, identity, addressed } = found;
    const { target } = addressed;
    try {
      await deps.execute(
        "decide",
        {
          session: target.session,
          actor: target.actor,
          channel: "teams",
          idempotencyKey: `teams:${interaction_id}`,
          chat: {
            platform: "teams",
            tenant_id: identity.tenant_id,
            conversation_id: card.conversation_id ?? identity.conversation_id ?? "",
            activity_id: card.message_id,
            interaction_id,
            identity: identity.basis,
          },
        },
        {
          project_id: card.project_id,
          case_id: card.case_id,
          requirement_id: target.requirementId,
          outcome,
          expected_version: version,
          evidence_ids,
        },
      );
      await worker.transaction((ctx) => queueCardSync(ctx.tx, scopeOf(ctx), card.case_id));
    } catch (error) {
      if (!isServiceError(error) || error.status >= 500) throw error;
      const changed = error.code === "conflict" && error.details?.current !== undefined;
      await worker.transaction((ctx) =>
        settle(
          ctx,
          card,
          changed
            ? { state: "open", line: approvalCard.changed }
            : { state: "refused", line: error.message },
        ),
      );
    }
  },
  async onFailed(ctx, job) {
    const card = await cardById(ctx.tx, job.payload.card_id, true);
    if (card) await settle(ctx, card, { state: "failed", line: approvalCard.failed });
  },
});

/** A card that could not reach its person, audited so it is never silent (docs/security.md). */
const cardUndelivered = (
  ctx: OperationContext,
  input: { cardId?: string; assignmentId: string; actorId: string; said: string },
) =>
  audit(ctx.tx, scopeOf(ctx), {
    kind: "chat.card_undelivered",
    actorId: null,
    channel: "system",
    ...(input.cardId ? { subjectKind: "chat_card", subjectId: input.cardId } : {}),
    detail: {
      platform: "teams",
      assignment_id: input.assignmentId,
      recipient_actor_id: input.actorId,
      said: input.said.slice(0, 500),
    },
  });

/**
 * A post Teams refused as `gone`. A stored conversation it names gone is forgotten, and the job
 * tries again, opening a new one; when the platform will not open one either (the app not added
 * or blocked), the card is audited as undelivered and not tried again. Email still carries the
 * notice.
 */
async function postGone(
  worker: WorkerView,
  input: { card: CardRow; identityId: string; conversation?: ChatConversation; said: string },
): Promise<"again" | "done"> {
  const { card, conversation } = input;
  await worker.transaction(async (ctx) => {
    if (conversation)
      await ctx.tx.execute(
        sql`UPDATE chat_identities SET service_url = NULL, conversation_id = NULL
             WHERE id = ${input.identityId} AND conversation_id = ${conversation.conversationId}`,
      );
    else
      await cardUndelivered(ctx, {
        cardId: card.id,
        assignmentId: card.assignment_id,
        actorId: card.actor_id,
        said: input.said,
      });
  });
  return conversation ? "again" : "done";
}

/**
 * A new Assignment's card, sent to its person where they connected an account (ADR 0014): one copy
 * per Assignment and person, kept so a retry sends it once its message is known. It goes to the
 * conversation the app last heard the account in, or one the platform opens. A card that cannot
 * be sent is audited (`chat.card_undelivered`), once the platform says it is gone or the job runs
 * out of attempts.
 */
const chatPostCard = defineJobKind({
  name: CHAT_POST_JOB,
  payload: z.object({ assignment_id: z.string(), actor_id: z.string() }),
  key: (p) => `chat-post:${p.assignment_id}:${p.actor_id}`,
  maxAttempts: 4,
  leaseSeconds: 60,
  async perform(job, worker) {
    const deps = chatDeps(worker);
    const port = deps.ports.chat;
    if (!port) return;
    const found = await worker.transaction(async (ctx) => {
      const identity = await identityOfActor(ctx.tx, job.payload.actor_id);
      const assignment = await one<{ status: string; project_id: string; case_id: string }>(
        ctx.tx,
        sql`SELECT status, project_id, case_id FROM assignments WHERE id = ${job.payload.assignment_id}`,
      );
      if (!identity || assignment?.status !== "open") return undefined;
      const owner = { ...assignment, organization_id: ctx.session.organizationId };
      const address = {
        ...owner,
        assignment_id: job.payload.assignment_id,
        actor_id: job.payload.actor_id,
      };
      const addressed = await addressedCard(ctx.tx, ctx.publicUrl, address);
      if (!addressed) return undefined;
      const card =
        (await one<CardRow>(
          ctx.tx,
          sql`INSERT INTO chat_cards (id, organization_id, project_id, case_id, assignment_id, actor_id, chat_identity_id, platform, state,
                shown_version, created_at, updated_at, created_by_actor_id)
              VALUES (${uuidv7()}, ${owner.organization_id}, ${owner.project_id}, ${owner.case_id}, ${address.assignment_id}, ${address.actor_id},
                ${identity.id}, 'teams', 'open', ${addressed.version}, ${ctx.now}, ${ctx.now}, ${ctx.actor.id})
              ON CONFLICT (assignment_id, actor_id, platform) DO NOTHING RETURNING ${cardColumns}`,
        )) ??
        (await one<CardRow>(
          ctx.tx,
          sql`SELECT ${cardColumns} FROM chat_cards WHERE assignment_id = ${address.assignment_id} AND actor_id = ${address.actor_id} AND platform = 'teams'`,
        ));
      return card && !card.message_id ? { card, identity, addressed } : undefined;
    });
    if (!found) return;
    const { card, identity, addressed } = found;
    const rendered = await renderOpen(deps, addressed, {
      basis: identity.basis,
      data: { organizationId: card.organization_id, cardId: card.id },
    });
    const conversation =
      identity.service_url && identity.conversation_id
        ? { serviceUrl: identity.service_url, conversationId: identity.conversation_id }
        : undefined;
    const user = {
      tenantId: identity.tenant_id,
      userId: identity.user_id,
      ...(identity.app_user_id ? { appUserId: identity.app_user_id } : {}),
    };
    let sent: ChatMessageRef;
    try {
      sent = await port.post({ user, ...(conversation ? { conversation } : {}) }, rendered.card);
    } catch (error) {
      if (!isPortError(error, "gone")) throw error;
      const next = await postGone(worker, {
        card,
        identityId: identity.id,
        ...(conversation ? { conversation } : {}),
        said: error.message,
      });
      if (next === "again") throw error;
      return;
    }
    await worker.transaction(async (ctx) => {
      await ctx.tx.execute(
        sql`UPDATE chat_cards SET service_url = ${sent.serviceUrl}, conversation_id = ${sent.conversationId}, message_id = ${sent.messageId},
              shown_version = ${rendered.version}, evidence_ids = ${uuidArray(rendered.evidenceIds)}, rendered_revision = revision
             WHERE id = ${card.id}`,
      );
      if (!conversation)
        await ctx.tx.execute(
          sql`UPDATE chat_identities SET service_url = ${sent.serviceUrl}, conversation_id = ${sent.conversationId}
               WHERE id = ${identity.id} AND service_url IS NULL`,
        );
    });
  },
  async onFailed(ctx, job, error) {
    const card = await one<{ id: string }>(
      ctx.tx,
      sql`SELECT id FROM chat_cards WHERE assignment_id = ${job.payload.assignment_id} AND actor_id = ${job.payload.actor_id} AND platform = 'teams'`,
    );
    await cardUndelivered(ctx, {
      ...(card ? { cardId: card.id } : {}),
      assignmentId: job.payload.assignment_id,
      actorId: job.payload.actor_id,
      said: error,
    });
  },
});

/** A copy to rewrite, with the revision the rewrite draws. */
type Due = CardRow & { assignment_status: string; case_requirement_id: string };

/**
 * Where a copy whose Assignment closed now stands (ADR 0014, core 5): the Decision that closed it,
 * said to the copy's person ("You chose Approve on 11 October 2026.", "Rowan Reviewer chose Approve
 * on 11 October 2026."), or no longer needed when none did, as when the Case ended.
 */
async function closedLine(ctx: OperationContext, card: Due) {
  const decided = await one<{
    actor_id: string;
    on_behalf_of_actor_id: string | null;
    outcome: string;
    occurred_at: Date;
  }>(
    ctx.tx,
    sql`SELECT actor_id, on_behalf_of_actor_id, outcome, occurred_at FROM decisions
         WHERE case_requirement_id = ${card.case_requirement_id} AND occurred_at >= ${card.created_at}
         ORDER BY occurred_at DESC, id DESC LIMIT 1`,
  );
  if (!decided) return { state: "closed" as const, line: approvalCard.noLongerNeeded };
  const decider = decided.on_behalf_of_actor_id ?? decided.actor_id;
  const names = await actorNames(ctx.tx, [decided.actor_id, decider]);
  const at = new Date(decided.occurred_at);
  const said = decisionSentence(
    names,
    { actorId: decided.actor_id, deciderId: decider, outcome: decided.outcome, at },
    card.actor_id,
  );
  return { state: "decided" as const, line: said };
}

/**
 * Rewrites every copy of a Case's cards whose state changed or whose Assignment closed, the
 * decider's and those of everyone else a pool asked, whether the decision was made in Teams, on
 * the web, or by email (ADR 0014, core 5). A copy is drawn from its row as it stands, and its
 * rendered revision kept only if no newer change came meanwhile. A platform that refuses one copy
 * leaves the rest drawn and the job to try that one again, unless it says the copy's conversation
 * is gone, which no try will change.
 */
const chatCardsSync = defineJobKind({
  name: CHAT_SYNC_JOB,
  payload: z.object({ case_id: z.string() }),
  key: (p) => syncKey(p.case_id),
  maxAttempts: 5,
  leaseSeconds: 120,
  async perform(job, worker) {
    const deps = chatDeps(worker);
    const port = deps.ports.chat;
    if (!port) return;
    let systemId = "";
    const due = await worker.transaction(async (ctx) => {
      systemId = ctx.actor.id;
      const found = await rows<Due>(
        ctx.tx,
        sql`SELECT c.id, c.organization_id, c.project_id, c.case_id, c.assignment_id, c.actor_id, c.chat_identity_id, c.state, c.line,
                   c.shown_version::int AS shown_version, c.evidence_ids::text[] AS evidence_ids, c.service_url, c.conversation_id,
                   c.message_id, c.revision, c.rendered_revision, c.created_at, x.status AS assignment_status, x.case_requirement_id
              FROM chat_cards c JOIN assignments x ON x.id = c.assignment_id
             WHERE c.case_id = ${job.payload.case_id}
               AND (c.revision > c.rendered_revision
                OR (x.status <> 'open' AND c.state IN ('open', 'recording', 'refused', 'failed')))
             ORDER BY c.id FOR UPDATE OF c`,
      );
      const out: CardRow[] = [];
      for (const card of found) {
        if (
          card.assignment_status === "open" ||
          card.state === "decided" ||
          card.state === "closed"
        ) {
          out.push(card);
          continue;
        }
        const to = await closedLine(ctx, card);
        const moved = await one<CardRow>(
          ctx.tx,
          sql`UPDATE chat_cards SET state = ${to.state}, line = ${to.line}, revision = revision + 1
               WHERE id = ${card.id} RETURNING ${cardColumns}`,
        );
        if (moved) out.push(moved);
      }
      return out.filter((c) => c.message_id && c.service_url && c.conversation_id);
    });
    let failed: unknown;
    for (const card of due) {
      try {
        const identity = await worker.transaction((ctx) =>
          identityById(ctx.tx, card.chat_identity_id),
        );
        const drawn = await renderCurrent(deps, systemId, card, identity?.basis);
        if (!drawn) continue;
        const at: ChatMessageRef = {
          serviceUrl: card.service_url as string,
          conversationId: card.conversation_id as string,
          messageId: card.message_id as string,
        };
        await port.update(at, drawn).catch((error: unknown) => {
          // A conversation gone, or the app removed: the copy cannot be rewritten, so it is not tried again.
          if (!isPortError(error, "gone")) throw error;
        });
        await worker.transaction((ctx) =>
          ctx.tx.execute(
            sql`UPDATE chat_cards SET rendered_revision = ${card.revision} WHERE id = ${card.id} AND revision = ${card.revision}`,
          ),
        );
      } catch (error) {
        failed ??= error;
      }
    }
    if (failed) throw failed;
  },
});

export const chatJobKinds = [chatDecide, chatPostCard, chatCardsSync];
