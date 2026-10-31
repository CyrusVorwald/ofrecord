import { type CaseState, isPending } from "@ofrecord/engine";
import type { Evaluation } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { RequirementCatalog } from "../cases/catalog.ts";
import type { Scope } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { createNotices, type NoticeInput, noticeKey } from "./index.ts";

/**
 * A participant's receipt and result (wave 7, outside O21), as DocuSign emails each signer once an
 * envelope completes: `received` when their own Decision satisfies what was asked of them, keyed by
 * it, and `accepted` once every Requirement that waits on what they sent is decided (its reviews,
 * or a Condition's confirmation), keyed by their Decision, so it is said once (review S3). Neither
 * carries a link, since nothing waits on them; both reply in the ask's thread.
 */
export async function noticeParticipantResults(
  tx: Tx,
  scope: Scope,
  input: {
    projectId: string;
    caseId: string;
    decision: { id: string; actorId: string; requirementId: string; effect: string };
    state: CaseState;
    /** The evaluation after the Decision, whose Requirements say whether all that wait on it are decided. */
    after: Evaluation;
  },
): Promise<void> {
  const { decision, state } = input;
  if (!decision.effect.startsWith("satisfies")) return;
  const notices: NoticeInput[] = [];
  const at = { projectId: input.projectId, caseId: input.caseId };
  const participants = await participantIds(tx, [
    decision.actorId,
    ...state.decisions.map((d) => d.actorId),
  ]);
  if (participants.has(decision.actorId)) {
    notices.push({
      kind: "received",
      key: noticeKey.received(decision.id),
      actorId: decision.actorId,
      ...at,
      assignmentId: await askOf(tx, input.caseId, decision.requirementId, decision.actorId),
      detail: { decision_id: decision.id, requirement_id: decision.requirementId },
    });
  }
  // What this Decision accepts: each Requirement it waits on a participant satisfied, once every
  // Requirement that waits on it is decided too, so "accepted" is said once and only when it is so
  // (review S3); one accepted with a condition says the condition.
  const catalog = RequirementCatalog.of(state.definition, state.changes);
  for (const id of catalog.spec(decision.requirementId)?.dependsOn ?? []) {
    const sent = state.decisions.findLast(
      // R waits on `id`, so the last satisfying Decision on it is the one in force.
      (d) => d.requirementId === id && d.effect.startsWith("satisfies"),
    );
    if (!sent || !participants.has(sent.actorId)) continue;
    const dependents = input.after.requirements.filter((r) =>
      catalog.spec(r.id)?.dependsOn?.includes(id),
    );
    if (dependents.some((r) => isPending(r.status))) continue;
    const condition = conditionOf(state, catalog, dependents);
    notices.push({
      kind: "accepted",
      key: noticeKey.accepted(sent.id),
      actorId: sent.actorId,
      ...at,
      assignmentId: await askOf(tx, input.caseId, id, sent.actorId),
      detail: {
        decision_id: decision.id,
        requirement_id: id,
        sent_decision_id: sent.id,
        ...(condition ? { condition } : {}),
      },
    });
  }
  await createNotices(tx, scope, notices);
}

/**
 * The text of a Condition a Decision accepting it set, when one did: the owner's Requirement it
 * added is named by the decider's words.
 */
function conditionOf(
  state: CaseState,
  catalog: ReturnType<typeof RequirementCatalog.of>,
  dependents: Evaluation["requirements"],
): string | undefined {
  const ids = new Set(dependents.flatMap((r) => r.satisfiedBy.map((d) => d.id)));
  const conditional = state.decisions.find(
    (d) => ids.has(d.id) && d.effect === "satisfies_with_condition",
  );
  if (!conditional) return undefined;
  const added = state.changes.find(
    (c) =>
      c.kind === "added" &&
      c.origin === "condition" &&
      c.decisionId === conditional.id &&
      c.requirementId.endsWith("-provide"),
  );
  return added && "requirementId" in added ? catalog.spec(added.requirementId)?.name : undefined;
}

/** Which of `ids` are External Participants. */
async function participantIds(tx: Tx, ids: string[]): Promise<Set<string>> {
  const found = await rows<{ id: string }>(
    tx,
    sql`SELECT id FROM actors WHERE id = ANY(${uuidArray([...new Set(ids)])}) AND kind = 'external_participant'`,
  );
  return new Set(found.map((r) => r.id));
}

/** The participant's own Assignment of the Requirement, the latest, whose thread the notice joins. */
async function askOf(tx: Tx, caseId: string, requirementId: string, actorId: string) {
  const found = await one<{ id: string }>(
    tx,
    sql`SELECT a.id FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
         WHERE a.case_id = ${caseId} AND cr.requirement_id = ${requirementId} AND a.assignee_actor_id = ${actorId}
         ORDER BY a.created_at DESC, a.id DESC LIMIT 1`,
  );
  return found?.id ?? null;
}
