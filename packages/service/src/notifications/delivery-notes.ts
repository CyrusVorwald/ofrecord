import { type DeliveryFailureKind, deliveryFailure } from "@ofrecord/engine";
import type { Evaluation } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { rows, type Tx } from "../session/index.ts";

/** A recorded failure behind a raised acknowledgement, with the address its notice went to. */
interface RaisedFailure {
  id: string;
  participant: boolean;
  raised_requirement_id: string;
  failure: DeliveryFailureKind;
  requirement_id: string;
  person: string | null;
  address: string | null;
  /** The address still stands bounced or blocked, so the notice may not go to it unchanged. */
  address_failing: boolean;
}

/** Whether the address a person's notices go to still stands bounced or blocked (`addresses.ts`). */
const failingAddress = (address: ReturnType<typeof sql>) =>
  sql`EXISTS (SELECT 1 FROM email_addresses e WHERE e.address = lower(${address})
                 AND e.cleared_at IS NULL AND e.state IN ('bounced', 'blocked'))`;

/**
 * How a bounce or block may go again (`deliveryFailure.next`): only to a corrected address while
 * the person's still fails, a party's (`correct`), or for a member, whose address comes from their
 * invitation, not at all until it changes (`invite`); as it is otherwise.
 */
const resendOf = (f: { participant: boolean; address_failing: boolean }) =>
  !f.address_failing ? "again" : f.participant ? "correct" : "invite";

/** The failures behind the Case's raised acknowledgements, oldest first. */
const raisedFailures = (tx: Tx, caseId: string) =>
  rows<RaisedFailure>(
    tx,
    sql`SELECT df.id, ep.actor_id IS NOT NULL AS participant, df.raised_requirement_id, df.failure, cr.requirement_id, ac.display_name AS person,
               COALESCE(m.email, ep.email) AS address, ${failingAddress(sql`COALESCE(m.email, ep.email)`)} AS address_failing
          FROM delivery_failures df
          JOIN assignments a ON a.id = df.assignment_id
          JOIN case_requirements cr ON cr.id = a.case_requirement_id
          LEFT JOIN actors ac ON ac.id = df.actor_id
          LEFT JOIN members m ON m.actor_id = df.actor_id
          LEFT JOIN external_participants ep ON ep.actor_id = df.actor_id
         WHERE df.case_id = ${caseId} AND df.raised_requirement_id IS NOT NULL
         ORDER BY df.created_at, df.id`,
  );

/** What a reader is told on one acknowledgement a delivery failure raised, and what they may do. */
interface DeliveryNote {
  sentence: string;
  address: string | null;
  reassign_requirement_id: string | null;
  delivery_failure_id: string;
  may_send_again: boolean;
  address_correctable: boolean;
  address_failing: boolean;
}

/**
 * What a reader is told on each acknowledgement a delivery failure raised, by its id: what happened,
 * with the address the notice went to for a Member, who may list the Organization's Members and so
 * read it there; what to do, worded by whether the engine offers them Reassign on the requirement
 * whose notice failed, which is then named so the page can offer it; and the acknowledgement's ask.
 */
export async function deliveryNotes(
  tx: Tx,
  input: { caseId: string; evaluation: Evaluation; readerIsMember: boolean },
) {
  const { evaluation, readerIsMember } = input;
  const notes: Record<string, DeliveryNote> = {};
  for (const f of await raisedFailures(tx, input.caseId)) {
    const failed = evaluation.requirements.find((r) => r.id === f.requirement_id);
    const mayReassign = evaluation.actions.some(
      (a) => a.command === "reassign" && a.requirementId === f.requirement_id,
    );
    const address = readerIsMember ? f.address : null;
    const happened = deliveryFailure.sentence(
      f.failure,
      f.person ?? "Someone",
      address ?? undefined,
    );
    const resend = resendOf(f);
    const next = deliveryFailure.next(
      f.failure,
      failed?.name ?? f.requirement_id,
      mayReassign,
      resend,
    );
    const mayResend = mayReassign && f.failure !== "complained" && resend !== "invite";
    notes[f.raised_requirement_id] = {
      sentence: `${happened} ${next} ${deliveryFailure.acknowledge}`,
      address,
      reassign_requirement_id: mayReassign ? f.requirement_id : null,
      delivery_failure_id: f.id,
      may_send_again: mayResend,
      address_correctable: mayResend && f.participant,
      address_failing: mayResend && f.address_failing,
    };
  }
  return notes;
}

/**
 * What a notice of a raised acknowledgement tells its recipient to do, worded by whether they hold
 * `project.assignments.manage`, since a notice has no evaluation of its own reader; null when the
 * acknowledgement names no recorded failure.
 */
export async function deliveryNext(
  tx: Tx,
  input: {
    raisedRequirementId: string;
    requirementName: (id: string) => string;
    mayReassign: boolean;
  },
): Promise<string | null> {
  const [f] = await rows<{
    failure: DeliveryFailureKind;
    requirement_id: string;
    participant: boolean;
    address_failing: boolean;
  }>(
    tx,
    sql`SELECT df.failure, cr.requirement_id, ep.actor_id IS NOT NULL AS participant,
               ${failingAddress(sql`COALESCE(m.email, ep.email)`)} AS address_failing
          FROM delivery_failures df
          JOIN assignments a ON a.id = df.assignment_id
          JOIN case_requirements cr ON cr.id = a.case_requirement_id
          LEFT JOIN members m ON m.actor_id = df.actor_id
          LEFT JOIN external_participants ep ON ep.actor_id = df.actor_id
         WHERE df.raised_requirement_id = ${input.raisedRequirementId}`,
  );
  return f
    ? deliveryFailure.next(
        f.failure,
        input.requirementName(f.requirement_id),
        input.mayReassign,
        resendOf(f),
      )
    : null;
}
