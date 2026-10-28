import { uuidv7 } from "@ofrecord/db/ids";
import { disableConfirmation } from "@ofrecord/engine";
import type { ParticipantRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/organization";
import { type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import { audit } from "./audit/log.ts";
import { invalid, notFound, ServiceError } from "./errors.ts";
import { rebuildCasesReferencing } from "./jobs/kinds/rebuild-projections.ts";
import { participantParties } from "./members.ts";
import { idPage } from "./pagination.ts";
import { asSystem } from "./permissions.ts";
import { displayNameOf, recordDisplayNames } from "./records/display-name.ts";
import { PARTY } from "./records/party.ts";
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
    ORDER BY e.occurred_at DESC, e.id DESC LIMIT 1) END AS disabled_by_actor_id,
  (SELECT s.state FROM email_addresses s WHERE s.address = lower(ep.email) AND s.cleared_at IS NULL) AS email_state`;

/** The participants `where` names, as `ParticipantRow`, the enabled first, by when they were invited. */
const participantRows = (tx: Tx, where: SQL) =>
  rows<z.input<typeof ParticipantRow>>(
    tx,
    sql`SELECT ${participantColumns} FROM external_participants ep JOIN actors a ON a.id = ep.actor_id
         WHERE ${where} ORDER BY a.disabled_at IS NOT NULL, ep.created_at, ep.actor_id`,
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
         WHERE r.id = ${recordId} AND o.slug = ${PARTY.slug} AND o.is_builtin AND o.project_id IS NULL`,
  );
  if (!found) throw notFound("That party was not found.");
  if (!found.archived) return;
  const names = await recordDisplayNames(tx, [{ record_id: recordId, number: 0 }], null);
  throw invalid(`${names.text(recordId) ?? "That party"} is archived.`);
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
    affected: { actorId: row.actor_id },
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
    await asSystem(ctx.tx, ctx.session, (tx) =>
      rebuildCasesReferencing(tx, scopeOf(ctx), input.record_id),
    );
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
    await asSystem(ctx.tx, ctx.session, (tx) =>
      rebuildCasesReferencing(tx, scopeOf(ctx), row.party_record_id),
    );
    return row;
  },
});

/**
 * What disabling each of `actorIds` would close, counted as the repair closes it and read as the
 * System, since the repair reaches every Case: the open Cases an open Assignment asks them on, and
 * those where none of the Requirements asking them would still ask someone else.
 */
const disableCounts = (tx: Tx, actorIds: string[]) =>
  rows<{ actor_id: string; open_cases: number; unasked_cases: number }>(
    tx,
    sql`SELECT actor_id, count(*)::int AS open_cases, count(*) FILTER (WHERE unasked)::int AS unasked_cases
        FROM (SELECT a.assignee_actor_id AS actor_id, a.case_id,
                bool_and(NOT EXISTS (SELECT 1 FROM assignments o
                  WHERE o.case_requirement_id = a.case_requirement_id AND o.status = 'open'
                    AND o.assignee_actor_id IS DISTINCT FROM a.assignee_actor_id)) AS unasked
              FROM assignments a JOIN cases c ON c.id = a.case_id AND c.final_state IS NULL
              WHERE a.status = 'open' AND a.assignee_actor_id = ANY(${uuidArray(actorIds)})
              GROUP BY a.assignee_actor_id, a.case_id) asked
        GROUP BY actor_id`,
  );

/**
 * Each of `found` with what disabling them would close and the engine's confirmation of it, to a
 * reader who may disable them while they are enabled (2); null otherwise.
 */
async function withDisabling<T extends z.input<typeof ParticipantRow>>(
  ctx: OperationContext,
  found: T[],
) {
  const enabled = ctx.permissions.organization.has("org.members.manage")
    ? found.filter((p) => !p.disabled_at).map((p) => p.actor_id)
    : [];
  const counts = enabled.length
    ? await asSystem(ctx.tx, ctx.session, (tx) => disableCounts(tx, enabled))
    : [];
  return found.map((p) => {
    if (!enabled.includes(p.actor_id)) return { ...p, disabling: null };
    const { open_cases = 0, unasked_cases = 0 } =
      counts.find((c) => c.actor_id === p.actor_id) ?? {};
    const confirmation = disableConfirmation(p.display_name, open_cases, unasked_cases);
    return { ...p, disabling: { open_cases, unasked_cases, confirmation } };
  });
}

/**
 * The people invited for each of `recordIds` that is a Party's, by Record, none for a Party with
 * none; to a reader who may disable them, each enabled one with what disabling them would close
 * and the engine's confirmation of it (2).
 */
export async function peopleOf(ctx: OperationContext, recordIds: readonly string[]) {
  const parties = await rows<{ id: string }>(
    ctx.tx,
    sql`SELECT r.id FROM records r JOIN objects o ON o.id = r.object_id AND o.slug = ${PARTY.slug} AND o.is_builtin
         WHERE r.id = ANY(${uuidArray(recordIds)}) AND o.project_id IS NULL`,
  );
  const found = await participantRows(
    ctx.tx,
    sql`ep.party_record_id = ANY(${uuidArray(recordIds)})`,
  );
  const people = await withDisabling(ctx, found);
  return new Map(parties.map((r) => [r.id, people.filter((p) => p.party_record_id === r.id)]));
}

/**
 * Everyone outside the organization invited for a party (wave 7, SET-X4), as Slack's admin lists
 * its guests: each with their party's name, read as the reader reads the party, and when a case
 * last asked them, by their newest Assignment.
 */
const listParticipants = implement(contracts.listParticipants, {
  scope: "organization",
  async handler(ctx, { status, q, ...input }) {
    const party = displayNameOf(sql`ep.party_record_id`, null);
    const like = q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const where = [
      status === "enabled"
        ? sql`a.disabled_at IS NULL`
        : status === "disabled"
          ? sql`a.disabled_at IS NOT NULL`
          : sql`true`,
      like
        ? sql`(a.display_name ILIKE ${like} OR ep.email ILIKE ${like} OR ${party} ILIKE ${like})`
        : sql`true`,
    ];
    const found = await idPage<
      z.input<typeof ParticipantRow> & {
        id: string;
        party_name: string | null;
        last_asked_at: string | null;
      }
    >(
      ctx.tx,
      input,
      contracts.listParticipants.name,
      sql`ep.actor_id AS id, ${participantColumns}, ${party} AS party_name,
        (SELECT max(s.created_at) FROM assignments s WHERE s.assignee_actor_id = ep.actor_id) AS last_asked_at
        FROM external_participants ep JOIN actors a ON a.id = ep.actor_id`,
      sql.join(where, sql` AND `),
      sql`ep.actor_id`,
    );
    const items = await withDisabling(ctx, found.items);
    return {
      ...found,
      items: items.map(({ id: _, ...p }) => ({ ...p, party_name: p.party_name ?? "A party" })),
    };
  },
});

export const participantOperations = [
  inviteExternalParticipant,
  disableExternalParticipant,
  listParticipants,
];
