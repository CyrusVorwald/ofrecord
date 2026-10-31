import { uuidv7 } from "@ofrecord/db/ids";
import { approvalCard, decisionSentence } from "@ofrecord/engine";
import {
  type ChatAccess,
  type ChatConversation,
  type ChatMessageRef,
  isPortError,
} from "@ofrecord/ports";
import { chatPlatforms } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import { requiresSignIn } from "../cases/sign-in.ts";
import { isServiceError } from "../errors.ts";
import { defineJobKind } from "../jobs/define.ts";
import type { WorkerView } from "../jobs/kind.ts";
import { actorNames } from "../members.ts";
import type { OperationContext, RegistryDeps } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { identityById, identityOfActor } from "./identities.ts";
import {
  CHAT_DECIDE_JOB,
  CHAT_POST_JOB,
  CHAT_SYNC_JOB,
  postKey,
  queueCardSync,
  syncKey,
} from "./queue.ts";
import { renderCurrent } from "./render.ts";
import {
  addressedCard,
  type CardRow,
  cardById,
  cardColumns,
  offeredNow,
  renderOpen,
} from "./view.ts";
import { accessFor, workspaceLost } from "./workspaces.ts";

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
 * the person, on the platform's channel, `teams` or `slack`, under the Case lock with the engine's checks at this moment, at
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
  failure: null,
  quiet: "A press's own copy says OfRecord could not record it, and its email still works.",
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
    const { deps } = worker;
    const { card_id, interaction_id, outcome, version, evidence_ids } = job.payload;
    const found = await worker.transaction(async (ctx) => {
      const card = await cardById(ctx.tx, card_id, true);
      if (card?.state !== "recording") return undefined;
      const identity = await identityById(ctx.tx, card.chat_identity_id);
      const addressed = await addressedCard(ctx.tx, ctx.publicUrl, card);
      const refused =
        !identity || identity.revoked_at || !addressed
          ? approvalCard.notConnected(card.platform)
          : requiresSignIn(ctx.defaults, addressed.spec) && identity.basis !== "entra_same_tenant"
            ? approvalCard.signIn
            : undefined;
      if (refused) await settle(ctx, card, { state: "refused", line: refused });
      return refused || !identity || !addressed ? undefined : { card, identity, addressed };
    });
    if (!found) return;
    const { card, identity, addressed } = found;
    const { target } = addressed;
    if (!(await offeredNow(deps, addressed, identity.basis)).includes(outcome)) {
      await worker.transaction((ctx) =>
        settle(ctx, card, { state: "open", line: approvalCard.openToDecide }),
      );
      return;
    }
    try {
      await deps.registryCall(
        "decide",
        {
          session: target.session,
          actor: target.actor,
          channel: card.platform,
          idempotencyKey: `${card.platform}:${interaction_id}`,
          chat: {
            platform: card.platform,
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
  input: {
    cardId?: string;
    platform: string;
    assignmentId: string;
    actorId: string;
    said: string;
  },
) =>
  audit(ctx.tx, scopeOf(ctx), {
    kind: "chat.card_undelivered",
    actorId: null,
    channel: "system",
    ...(input.cardId ? { subjectKind: "chat_card", subjectId: input.cardId } : {}),
    affected: { actorId: input.actorId },
    detail: {
      platform: input.platform,
      assignment_id: input.assignmentId,
      recipient_actor_id: input.actorId,
      said: input.said.slice(0, 500),
    },
  });

/**
 * A post the platform refused as `gone`. A stored conversation it names gone is forgotten, and the
 * job tries again, opening a new one; when the platform will not open one either (the app not added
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
        platform: card.platform,
        assignmentId: card.assignment_id,
        actorId: card.actor_id,
        said: input.said,
      });
  });
  return conversation ? "again" : "done";
}

/**
 * A workspace whose token the platform says no longer works: recorded as lost, so no card is sent
 * with it again, and the card audited as undelivered. Email still carries the notice.
 */
async function accessGone(
  worker: WorkerView,
  input: { card: CardRow; workspaceId: string | undefined; said: string },
): Promise<void> {
  await worker.transaction(async (ctx) => {
    if (input.workspaceId)
      await workspaceLost(ctx.tx, scopeOf(ctx), {
        workspaceId: input.workspaceId,
        said: input.said,
      });
    await cardUndelivered(ctx, {
      cardId: input.card.id,
      platform: input.card.platform,
      assignmentId: input.card.assignment_id,
      actorId: input.card.actor_id,
      said: input.said,
    });
  });
}

/**
 * A post the platform refused: a token it ended records the workspace lost; a conversation gone is
 * forgotten and tried again, or audited when none opens; anything else is the job's to try again.
 */
async function postRefused(
  worker: WorkerView,
  error: unknown,
  input: {
    card: CardRow;
    identityId: string;
    workspaceId: string | undefined;
    conversation?: ChatConversation;
  },
): Promise<void> {
  if (isPortError(error, "access_revoked"))
    return accessGone(worker, {
      card: input.card,
      workspaceId: input.workspaceId,
      said: error.message,
    });
  if (!isPortError(error, "gone")) throw error;
  const next = await postGone(worker, {
    card: input.card,
    identityId: input.identityId,
    ...(input.conversation ? { conversation: input.conversation } : {}),
    said: error.message,
  });
  // Not the port's `gone`, which trying again would not change: the job tries again on purpose.
  if (next === "again")
    throw new Error("The conversation is gone and forgotten. The job tries again with a new one.", {
      cause: error,
    });
}

const PostPayload = z.object({
  assignment_id: z.string(),
  actor_id: z.string(),
  platform: z.enum(chatPlatforms),
});
type PostPayload = z.infer<typeof PostPayload>;

/** The copy a post sends, written once per Assignment, person, and platform, with what sending needs. */
async function copyToPost(ctx: OperationContext, p: PostPayload) {
  const identity = await identityOfActor(ctx.tx, p.actor_id, p.platform);
  const assignment = await one<{ status: string; project_id: string; case_id: string }>(
    ctx.tx,
    sql`SELECT status, project_id, case_id FROM assignments WHERE id = ${p.assignment_id}`,
  );
  if (!identity || assignment?.status !== "open") return undefined;
  const access = await accessFor(ctx.tx, ctx.ports.kms, p.platform, identity.tenant_id);
  if (!access) return undefined;
  const owner = { ...assignment, organization_id: ctx.session.organizationId };
  const address = { ...owner, ...p };
  const addressed = await addressedCard(ctx.tx, ctx.publicUrl, address);
  if (!addressed) return undefined;
  const card =
    (await one<CardRow>(
      ctx.tx,
      sql`INSERT INTO chat_cards (id, organization_id, project_id, case_id, assignment_id, actor_id, chat_identity_id, platform, state,
            shown_version, created_at, updated_at, created_by_actor_id)
          VALUES (${uuidv7()}, ${owner.organization_id}, ${owner.project_id}, ${owner.case_id}, ${p.assignment_id}, ${p.actor_id},
            ${identity.id}, ${p.platform}, 'open', ${addressed.version}, ${ctx.now}, ${ctx.now}, ${ctx.actor.id})
          ON CONFLICT (assignment_id, actor_id, platform) DO NOTHING RETURNING ${cardColumns}`,
    )) ??
    (await one<CardRow>(
      ctx.tx,
      sql`SELECT ${cardColumns} FROM chat_cards WHERE assignment_id = ${p.assignment_id} AND actor_id = ${p.actor_id} AND platform = ${p.platform}`,
    ));
  return card && !card.message_id ? { card, identity, addressed, ...access } : undefined;
}

/**
 * A new Assignment's card, sent to its person on a platform where they connected an account (ADR
 * 0014): one copy per Assignment, person, and platform, kept so a retry sends it once its message
 * is known. It goes to the conversation the app last heard the account in, or one the platform
 * opens; for Slack, with the token of the workspace the Organization added for the account. A card
 * that cannot be sent is audited (`chat.card_undelivered`), once the platform says it is gone, the
 * workspace's token no longer works, or the job runs out of attempts.
 */
const chatPostCard = defineJobKind({
  name: CHAT_POST_JOB,
  failure: null,
  quiet: "A card is sent beside its email, and one that cannot be sent is audited.",
  payload: PostPayload,
  key: (p) => postKey(p.assignment_id, p.actor_id, p.platform),
  maxAttempts: 4,
  leaseSeconds: 60,
  async perform(job, worker) {
    const { deps } = worker;
    const port = deps.ports.chat?.[job.payload.platform];
    if (!port) return;
    const found = await worker.transaction((ctx) => copyToPost(ctx, job.payload));
    if (!found) return;
    const { card, identity, addressed, access, workspaceId } = found;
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
      sent = await port.post(
        { user, ...(conversation ? { conversation } : {}), ...(access ? { access } : {}) },
        rendered.card,
      );
    } catch (error) {
      return postRefused(worker, error, {
        card,
        identityId: identity.id,
        workspaceId,
        ...(conversation ? { conversation } : {}),
      });
    }
    await worker.transaction(async (ctx) => {
      // The revision drawn, not the row's: a rewrite that closed the copy while it was posted, or a
      // close whose own check could not yet see it, leaves it due, and the sync draws it again.
      const stored = await one<{ revision: number; assignment_status: string }>(
        ctx.tx,
        sql`UPDATE chat_cards c SET service_url = ${sent.serviceUrl}, conversation_id = ${sent.conversationId}, message_id = ${sent.messageId},
              shown_version = ${rendered.version}, evidence_ids = ${uuidArray(rendered.evidenceIds)}, rendered_revision = ${card.revision}
             WHERE id = ${card.id}
            RETURNING c.revision, (SELECT status FROM assignments WHERE id = c.assignment_id) AS assignment_status`,
      );
      if (stored && (stored.revision !== card.revision || stored.assignment_status !== "open"))
        await queueCardSync(ctx.tx, scopeOf(ctx), card.case_id);
      if (!conversation)
        await ctx.tx.execute(
          sql`UPDATE chat_identities SET service_url = ${sent.serviceUrl}, conversation_id = ${sent.conversationId}
               WHERE id = ${identity.id} AND service_url IS NULL`,
        );
    });
  },
  async onFailed(ctx, job, error) {
    const p = job.payload;
    const card = await one<{ id: string }>(
      ctx.tx,
      sql`SELECT id FROM chat_cards WHERE assignment_id = ${p.assignment_id} AND actor_id = ${p.actor_id} AND platform = ${p.platform}`,
    );
    await cardUndelivered(ctx, {
      ...(card ? { cardId: card.id } : {}),
      platform: p.platform,
      assignmentId: p.assignment_id,
      actorId: p.actor_id,
      said: error,
    });
  },
});

/**
 * Rewrites one copy as its row now stands, then keeps the revision drawn unless a newer change
 * came meanwhile. A conversation gone, the app removed for the person, or the workspace's token
 * ended: the copy cannot be rewritten, so it is not tried again, and a token ended is recorded.
 */
async function rewrite(worker: WorkerView, deps: RegistryDeps, systemId: string, card: CardRow) {
  const port = deps.ports.chat?.[card.platform];
  const found = await worker.transaction(async (ctx) => {
    const identity = await identityById(ctx.tx, card.chat_identity_id);
    const access = identity
      ? await accessFor(ctx.tx, ctx.ports.kms, card.platform, identity.tenant_id)
      : null;
    return { identity, access };
  });
  const drawn =
    port && found.access && (await renderCurrent(deps, systemId, card, found.identity?.basis));
  if (port && found.access && drawn) {
    const at: ChatMessageRef = {
      serviceUrl: card.service_url as string,
      conversationId: card.conversation_id as string,
      messageId: card.message_id as string,
    };
    const { access, workspaceId } = found.access;
    await port.update(at, drawn, access as ChatAccess | undefined).catch(async (error: unknown) => {
      if (isPortError(error, "access_revoked") && workspaceId)
        return worker.transaction((ctx) =>
          workspaceLost(ctx.tx, scopeOf(ctx), { workspaceId, said: error.message }),
        );
      if (!isPortError(error, "gone")) throw error;
    });
  }
  await worker.transaction((ctx) =>
    ctx.tx.execute(
      sql`UPDATE chat_cards SET rendered_revision = ${card.revision} WHERE id = ${card.id} AND revision = ${card.revision}`,
    ),
  );
}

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
    zone: string | null;
  }>(
    ctx.tx,
    sql`SELECT actor_id, on_behalf_of_actor_id, outcome, occurred_at,
               (SELECT calendar->>'timeZone' FROM cases WHERE id = decisions.case_id) AS zone FROM decisions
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
    decided.zone ?? undefined,
  );
  // A press on this copy that someone else's decision beat says so (exploratory X-N10).
  const pressed = await one<{ outcome: string }>(
    ctx.tx,
    sql`SELECT outcome FROM chat_interactions WHERE chat_card_id = ${card.id} ORDER BY created_at DESC, id DESC LIMIT 1`,
  );
  const lost = pressed && decider !== card.actor_id && decided.actor_id !== card.actor_id;
  return {
    state: "decided" as const,
    line: lost ? approvalCard.notRecorded(pressed.outcome, said) : said,
  };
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
  failure: null,
  quiet: "A copy is drawn again by the next change to its case, and its email says the same.",
  payload: z.object({ case_id: z.string() }),
  key: (p) => syncKey(p.case_id),
  keyMode: "waiting",
  maxAttempts: 5,
  leaseSeconds: 120,
  async perform(job, worker) {
    const { deps } = worker;
    if (!deps.ports.chat) return;
    let systemId = "";
    const due = await worker.transaction(async (ctx) => {
      systemId = ctx.actor.id;
      // `x` is read unlocked on purpose: a close queues the next sync in its own transaction, and the
      // `waiting` key keeps that one behind this, so a stale status here is redrawn by it.
      const found = await rows<Due>(
        ctx.tx,
        sql`SELECT c.id, c.organization_id, c.project_id, c.case_id, c.assignment_id, c.actor_id, c.chat_identity_id, c.platform, c.state, c.line,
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
        await rewrite(worker, deps, systemId, card);
      } catch (error) {
        failed ??= error;
      }
    }
    if (failed) throw failed;
  },
});

export const chatJobKinds = [chatDecide, chatPostCard, chatCardsSync];
