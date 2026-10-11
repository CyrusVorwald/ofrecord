import { uuidv7 } from "@ofrecord/db/ids";
import type { ParticipantRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/organization";
import { type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import { audit } from "./audit/log.ts";
import { invalid, notFound, ServiceError } from "./errors.ts";
import { rebuildProjections } from "./jobs/kinds/rebuild-projections.ts";
import { participantParties } from "./members.ts";
import { asSystem } from "./permissions.ts";
import { recordDisplayNames } from "./records/display-name.ts";
import { implement, type OperationContext } from "./registry/definition.ts";
import { scopeOf } from "./scope.ts";
import { one, rows, type Tx } from "./session/index.ts";
import { lockTx, uuidArray } from "./sql.ts";

/**
 * External Participants (2; docs/tenancy-and-authorization.md, Administration): a person at a
 * Party, invited by email by whoever manages members, who acts by link on what a Case asks of them
 * and never signs in. Inviting sends nothing, since their first ask is their first email; disabling
 * revokes their links, and the repair each enqueues asks them or closes their Assignments.
 */

/** Where a deployment turns participant links off (docs/deployment-profiles.md). */
const LINKS_OFF = "This deployment sends no links to people outside the organization.";

/** A participant's row, their last act as far as the reader reads the Cases that hold it. */
const participantColumns = sql`ep.actor_id, a.display_name, ep.email, ep.party_record_id,
  ep.created_by_actor_id AS invited_by_actor_id, ep.created_at AS invited_at,
  (SELECT max(h.created_at) FROM case_history h WHERE h.actor_id = ep.actor_id) AS last_acted_at,
  a.disabled_at,
  CASE WHEN a.disabled_at IS NOT NULL THEN (SELECT e.actor_id FROM audit_events e
    WHERE e.kind = 'external_participant.disabled' AND e.subject_id = ep.actor_id
    ORDER BY e.occurred_at DESC, e.id DESC LIMIT 1) END AS disabled_by_actor_id`;

/** The participants `where` names, as `ParticipantRow`, by when they were invited. */
const participantRows = (tx: Tx, where: SQL) =>
  rows<z.input<typeof ParticipantRow>>(
    tx,
    sql`SELECT ${participantColumns} FROM external_participants ep JOIN actors a ON a.id = ep.actor_id
         WHERE ${where} ORDER BY ep.created_at, ep.actor_id`,
  );

async function participantRow(tx: Tx, actorId: string) {
  const [row] = await participantRows(tx, sql`ep.actor_id = ${actorId}`);
  if (!row) throw notFound("That person was not found.");
  return row;
}

/** The Party Record `recordId` names, of the Organization's built-in Party Object and not archived. */
async function partyRecord(tx: Tx, recordId: string): Promise<void> {
  const found = await one<{ archived: boolean }>(
    tx,
    sql`SELECT r.archived_at IS NOT NULL AS archived FROM records r JOIN objects o ON o.id = r.object_id
         WHERE r.id = ${recordId} AND o.slug = 'party' AND o.is_builtin AND o.project_id IS NULL`,
  );
  if (!found) throw notFound("That party was not found.");
  if (!found.archived) return;
  const names = await recordDisplayNames(tx, [{ record_id: recordId, number: 0 }], null);
  throw invalid(`${names.text(recordId) ?? "That party"} is archived.`);
}

/**
 * The repair of each open Case whose Party fact names the Record, read as the System, which reads
 * them all: it asks the Party's people now, opening their Assignments or closing them.
 */
async function repairCasesOf(ctx: OperationContext, recordId: string): Promise<void> {
  const open = await asSystem(ctx.tx, ctx.session, (tx) =>
    rows<{ id: string }>(
      tx,
      sql`SELECT DISTINCT c.id FROM cases c
            JOIN attribute_values v ON (v.record_id = c.record_id OR v.case_id = c.id) AND v.active_until IS NULL
            JOIN attributes t ON t.id = v.attribute_id AND t.type = 'record_reference'
           WHERE c.final_state IS NULL AND v.value->>'record_id' = ${recordId}
           ORDER BY c.id`,
    ),
  );
  await rebuildProjections.enqueueAll(
    ctx.tx,
    scopeOf(ctx),
    open.map((c) => ({ case_id: c.id })),
  );
}

/** The audit entry and the Party Record's event of a change to its people. */
async function recorded(
  ctx: OperationContext,
  kind: "external_participant.invited" | "external_participant.disabled",
  row: z.input<typeof ParticipantRow>,
  detail: Record<string, unknown>,
) {
  await audit(ctx.tx, scopeOf(ctx), {
    kind,
    actorId: ctx.actor.id,
    channel: ctx.channel,
    subjectKind: "external_participant",
    subjectId: row.actor_id,
    detail: { party_record_id: row.party_record_id, ...detail },
  });
  ctx.emit([
    {
      type: "record.updated",
      subjectId: row.party_record_id,
      projectId: null,
      payload: { record_id: row.party_record_id, attributes: [] },
    },
  ]);
}

/** An address another person holds: 409 with the problem at `email`, where it was typed. */
const taken = (message: string) =>
  new ServiceError("conflict", message, { issues: [{ path: ["email"], message }] });

/** Refuses an address a Member holds, naming them, or one invited for another Party, naming it. */
async function refuseTaken(ctx: OperationContext, email: string, recordId: string) {
  const member = await one<{ display_name: string }>(
    ctx.tx,
    sql`SELECT a.display_name FROM members m JOIN actors a ON a.id = m.actor_id
         WHERE lower(m.email) = ${email} AND m.status <> 'removed'`,
  );
  if (member) throw taken(`That address belongs to ${member.display_name}, a member.`);
  return refuseInvited(ctx.tx, email, recordId);
}

/**
 * Refuses an address invited for a Party other than `recordId`, naming it, under the `participants`
 * lock its caller holds, which `invite-member` takes too; answers the invitation for `recordId`.
 */
export async function refuseInvited(tx: Tx, email: string, recordId?: string) {
  const invited = await one<{ actor_id: string; party_record_id: string }>(
    tx,
    sql`SELECT actor_id, party_record_id FROM external_participants WHERE lower(email) = ${email}`,
  );
  if (!invited || invited.party_record_id === recordId) return invited;
  const party = (await participantParties(tx, [invited.actor_id])).get(invited.actor_id);
  throw taken(`That address is invited for ${party?.name ?? "another party"}.`);
}

const inviteExternalParticipant = implement(contracts.inviteExternalParticipant, {
  scope: "organization",
  async handler(ctx, input) {
    if (!ctx.defaults.external_participant_links) throw invalid(LINKS_OFF);
    await partyRecord(ctx.tx, input.record_id);
    // One invitation of an address at a time, so two never both find it free.
    await lockTx(ctx.tx, "participants", ctx.session.organizationId);
    const email = input.email.toLowerCase();
    const existing = await refuseTaken(ctx, email, input.record_id);
    let actorId: string;
    let returning = false;
    if (existing) {
      actorId = existing.actor_id;
      // The same address for the same Party brings the same Actor back, its name kept.
      returning = Boolean(
        await one(
          ctx.tx,
          sql`UPDATE actors SET disabled_at = NULL WHERE id = ${actorId} AND disabled_at IS NOT NULL RETURNING id`,
        ),
      );
    } else {
      actorId = uuidv7();
      await ctx.tx.execute(
        sql`INSERT INTO actors (id, organization_id, kind, display_name, created_by_actor_id)
            VALUES (${actorId}, ${ctx.session.organizationId}, 'external_participant', ${input.display_name}, ${ctx.actor.id})`,
      );
      await ctx.tx.execute(
        sql`INSERT INTO external_participants (id, organization_id, actor_id, email, party_record_id, created_at, created_by_actor_id)
            VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${actorId}, ${input.email}, ${input.record_id}, ${ctx.now}, ${ctx.actor.id})`,
      );
    }
    const row = await participantRow(ctx.tx, actorId);
    if (existing && !returning) return row;
    await recorded(ctx, "external_participant.invited", row, { email: row.email, returning });
    await repairCasesOf(ctx, input.record_id);
    return row;
  },
});

const disableExternalParticipant = implement(contracts.disableExternalParticipant, {
  scope: "organization",
  async handler(ctx, input) {
    await lockTx(ctx.tx, "participants", ctx.session.organizationId);
    const found = await participantRow(ctx.tx, input.actor_id);
    if (found.disabled_at) return found;
    await ctx.tx.execute(
      sql`UPDATE actors SET disabled_at = ${ctx.now} WHERE id = ${input.actor_id}`,
    );
    const row = {
      ...found,
      disabled_at: ctx.now.toISOString(),
      disabled_by_actor_id: ctx.actor.id,
    };
    // Read as the System, which reads every link, so none outlives the person.
    const revoked = await asSystem(ctx.tx, ctx.session, (tx) =>
      rows<{ id: string }>(
        tx,
        sql`UPDATE magic_links SET revoked_at = ${ctx.now}
             WHERE actor_id = ${input.actor_id} AND used_at IS NULL AND revoked_at IS NULL RETURNING id`,
      ),
    );
    await recorded(ctx, "external_participant.disabled", row, {
      revoked_link_ids: revoked.map((l) => l.id),
    });
    await repairCasesOf(ctx, row.party_record_id);
    return row;
  },
});

/** The people invited for each of `recordIds` that is a Party's, by Record, none for a Party with none. */
export async function peopleOf(tx: Tx, recordIds: readonly string[]) {
  const parties = await rows<{ id: string }>(
    tx,
    sql`SELECT r.id FROM records r JOIN objects o ON o.id = r.object_id AND o.slug = 'party' AND o.is_builtin
         WHERE r.id = ANY(${uuidArray(recordIds)}) AND o.project_id IS NULL`,
  );
  const found = await participantRows(tx, sql`ep.party_record_id = ANY(${uuidArray(recordIds)})`);
  return new Map(parties.map((r) => [r.id, found.filter((p) => p.party_record_id === r.id)]));
}

export const participantOperations = [inviteExternalParticipant, disableExternalParticipant];
