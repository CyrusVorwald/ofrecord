import { type DeliveryFailureKind, deliveryFailure, SOMEONE } from "@ofrecord/engine";
import type { Evaluation } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { rows, type Tx } from "../session/index.ts";
import { addressStanding, SOFT_RETRY_WAIT_MS } from "./addresses.ts";

/** A recorded failure behind a raised acknowledgement, with the address its notice went to. */
interface RaisedFailure {
  id: string;
  participant: boolean;
  raised_requirement_id: string;
  failure: DeliveryFailureKind;
  requirement_id: string;
  person: string | null;
  address: string | null;
  /** The address stands bounced or blocked for good, so the notice may not go to it unchanged. */
  address_failing: boolean;
  /** When a soft failure of the address stands, its time. */
  soft_failed_at: Date | null;
  /** Whether this failure was the address's for good, as the provider reported it. */
  permanent: boolean;
}

/**
 * How a bounce or block may go again (`deliveryFailure.next`): only to a corrected address while
 * the person's fails for good, a party's (`correct`), or for a member, whose address comes from
 * their invitation, not at all until it changes (`invite`); unchanged, later, while a soft failure
 * stands (`later`); as it is otherwise.
 */
const resendOf = (f: {
  participant: boolean;
  address_failing: boolean;
  soft_failed_at: Date | null;
}) => {
  if (f.address_failing) return f.participant ? "correct" : "invite";
  return f.soft_failed_at ? "later" : "again";
};

/**
 * Whether a failure's notice may go again, the one rule the case's notes offer and
 * `send-notice-again` holds to: never after a complaint; to an address that fails for good, only
 * once it is corrected (a party's) or the person is invited at another (a member's); after a soft
 * failure, unchanged once `SOFT_RETRY_WAIT_MS` has passed since it was reported; else now.
 */
export function resendStanding(
  f: {
    failure: string;
    participant: boolean;
    address_failing: boolean;
    soft_failed_at: Date | null;
  },
  now: Date,
): { may: "never" | "correct" | "invite" | "now" } | { may: "later"; after: Date } {
  if (f.failure === "complained") return { may: "never" };
  if (f.address_failing) return { may: f.participant ? "correct" : "invite" };
  const after = f.soft_failed_at ? f.soft_failed_at.getTime() + SOFT_RETRY_WAIT_MS : 0;
  return after > now.getTime() ? { may: "later", after: new Date(after) } : { may: "now" };
}

/** The failures behind the Case's raised acknowledgements, oldest first. */
const raisedFailures = (tx: Tx, caseId: string) =>
  rows<RaisedFailure>(
    tx,
    sql`SELECT df.id, ep.actor_id IS NOT NULL AS participant, df.raised_requirement_id, df.failure, df.permanent, cr.requirement_id, ac.display_name AS person,
               COALESCE(m.email, ep.email) AS address, ${addressStanding(sql`COALESCE(m.email, ep.email)`)}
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
  send_again_after: string | null;
}

/**
 * What a reader is told on each acknowledgement a delivery failure raised, by its id: what happened,
 * with the address the notice went to for a Member, who may list the Organization's Members and so
 * read it there; what to do, worded by whether the engine offers them Reassign on the requirement
 * whose notice failed, which is then named so the page can offer it; and the acknowledgement's ask.
 */
export async function deliveryNotes(
  tx: Tx,
  input: { caseId: string; evaluation: Evaluation; readerIsMember: boolean; now: Date },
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
      f.person ?? SOMEONE,
      address ?? undefined,
      f.permanent,
    );
    const resend = resendOf(f);
    const next = deliveryFailure.next(
      f.failure,
      failed?.name ?? f.requirement_id,
      mayReassign,
      resend,
    );
    const standing = resendStanding(f, input.now);
    const mayResend = mayReassign && standing.may !== "never" && standing.may !== "invite";
    notes[f.raised_requirement_id] = {
      sentence: `${happened} ${next} ${deliveryFailure.acknowledge}`,
      address,
      reassign_requirement_id: mayReassign ? f.requirement_id : null,
      delivery_failure_id: f.id,
      may_send_again: mayResend,
      address_correctable: mayResend && f.participant,
      address_failing: mayResend && f.address_failing,
      send_again_after: mayResend && standing.may === "later" ? standing.after.toISOString() : null,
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
    soft_failed_at: Date | null;
  }>(
    tx,
    sql`SELECT df.failure, cr.requirement_id, ep.actor_id IS NOT NULL AS participant,
               ${addressStanding(sql`COALESCE(m.email, ep.email)`)}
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
