import { sql } from "drizzle-orm";
import { enqueue } from "../jobs/queue.ts";
import type { Scope } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { textArray, uuidArray } from "../sql.ts";

/**
 * The chat jobs' names and their enqueues by name (ADR 0014), for the places that may not import
 * the jobs themselves: closing an Assignment in a command's projections, and sending its notice.
 */
export const CHAT_DECIDE_JOB = "chat-decide";
export const CHAT_POST_JOB = "chat-post-card";
export const CHAT_SYNC_JOB = "chat-cards-sync";

/** A card's post, one pending per Assignment, person, and platform. */
export const postKey = (assignmentId: string, actorId: string, platform: string) =>
  `chat-post:${assignmentId}:${actorId}:${platform}`;

/** The rewrite job of a Case's cards, one pending per Case. */
export const syncKey = (caseId: string) => `chat-sync:${caseId}`;

/** Queues the rewrite of a Case's cards, one waiting at a time. */
export const queueCardSync = (tx: Tx, scope: Scope, caseId: string) =>
  enqueue(tx, scope, { kind: CHAT_SYNC_JOB, payload: { case_id: caseId }, key: syncKey(caseId) });

/**
 * Every copy of a card is rewritten once its Assignment closes, whoever decided and wherever (ADR
 * 0014, core 5): a command that closed Assignments with a live copy queues the rewrite of its Case.
 */
export async function queueRewritesOnClose(
  tx: Tx,
  scope: Scope,
  caseId: string,
  closedAssignmentIds: readonly string[],
): Promise<void> {
  if (closedAssignmentIds.length === 0) return;
  const live = await one(
    tx,
    sql`SELECT 1 FROM chat_cards WHERE assignment_id = ANY(${uuidArray(closedAssignmentIds)})
          AND state IN ('open', 'recording', 'refused', 'failed') LIMIT 1`,
  );
  if (live) await queueCardSync(tx, scope, caseId);
}

/**
 * A new Assignment's card for its person on each platform the deployment reaches them on where
 * they have a chat identity: queued as the Assignment's notice is sent, so a notice held or dropped
 * holds or drops it.
 */
export async function queueCardPost(
  tx: Tx,
  scope: Scope,
  input: { assignmentId: string; actorId: string; platforms: readonly string[] },
): Promise<void> {
  const connected = await rows<{ platform: string }>(
    tx,
    sql`SELECT DISTINCT platform FROM chat_identities
         WHERE actor_id = ${input.actorId} AND platform = ANY(${textArray([...input.platforms])}) AND revoked_at IS NULL
         ORDER BY platform`,
  );
  for (const { platform } of connected)
    await enqueue(tx, scope, {
      kind: CHAT_POST_JOB,
      payload: { assignment_id: input.assignmentId, actor_id: input.actorId, platform },
      key: postKey(input.assignmentId, input.actorId, platform),
    });
}
