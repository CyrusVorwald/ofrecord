import { participantLabel } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import { recordDisplayNames } from "./records/display-name.ts";
import { PARTY } from "./records/party.ts";
import { one, rows, type Tx } from "./session/index.ts";
import { textArray, uuidArray } from "./sql.ts";

/** Whom a notice can reach: a Member in one of the statuses asked for, with an enabled Actor. */
export interface Recipient {
  /** A Member, or where asked for an External Participant (2), who is told by link alone. */
  kind: "member" | "external_participant";
  actor_id: string;
  email: string;
  display_name: string;
  /** The Organization's name, for the footer of a notice. */
  organization: string;
  /** The Organization's slug, for a link to its sign-in. */
  organization_slug: string;
  /** Its short name, or its name, for who an outside participant's email is from (wave 7, O1). */
  organization_short: string;
}

/**
 * Whom a notice may reach among `actorIds`, ordered by Actor: the Members with enabled Actors whose
 * status is one of `statuses`, and with `participants` the enabled External Participants (2).
 */
export const recipientsIn = (
  tx: Tx,
  actorIds: readonly string[],
  statuses: readonly ("active" | "invited")[],
  participants: boolean,
): Promise<Recipient[]> =>
  actorIds.length === 0
    ? Promise.resolve([])
    : rows<Recipient>(
        tx,
        sql`SELECT 'member' AS kind, m.actor_id, m.email, a.display_name, o.name AS organization, o.slug AS organization_slug, COALESCE(o.short_name, o.name) AS organization_short
              FROM members m
              JOIN actors a ON a.id = m.actor_id
              JOIN organizations o ON o.id = m.organization_id
             WHERE m.status = ANY(${textArray(statuses)}) AND a.disabled_at IS NULL
               AND m.actor_id = ANY(${uuidArray(actorIds)})
            UNION ALL
            SELECT 'external_participant', ep.actor_id, ep.email, a.display_name, o.name, o.slug, COALESCE(o.short_name, o.name)
              FROM external_participants ep
              JOIN actors a ON a.id = ep.actor_id
              JOIN organizations o ON o.id = ep.organization_id
             WHERE ${participants}::boolean AND a.disabled_at IS NULL
               AND ep.actor_id = ANY(${uuidArray(actorIds)})
             ORDER BY actor_id`,
      );

/**
 * The active Members with enabled Actors among `actorIds`. The one definition of "still here" that
 * emailed links, notices, and raised failures share.
 */
export const activeMembers = (tx: Tx, actorIds: readonly string[]): Promise<Recipient[]> =>
  recipientsIn(tx, actorIds, ["active"], false);

/** Actors' display names by id, as the engine's sentences take them; an External Participant's with their Party. */
export const actorNames = async (
  tx: Tx,
  actorIds: readonly string[],
): Promise<Record<string, string>> =>
  actorIds.length === 0
    ? {}
    : labelled(
        tx,
        await rows<NamedActor>(
          tx,
          sql`SELECT id, display_name, kind FROM actors WHERE id = ANY(${uuidArray(actorIds)})`,
        ),
      );

/** An Actor as its name is read. */
export interface NamedActor {
  id: string;
  display_name: string;
  kind: string;
}

/**
 * Each Actor's name by id, an External Participant's as the engine's `participantLabel` gives it
 * (2): "Dana Reyes of Ferncliff Housing Alliance", the name alone where the Party is a person or
 * bears it, so every surface a Member reads names them alike.
 */
export async function labelled(
  tx: Tx,
  actors: readonly NamedActor[],
): Promise<Record<string, string>> {
  const parties = await participantParties(
    tx,
    actors.filter((a) => a.kind === "external_participant").map((a) => a.id),
  );
  return Object.fromEntries(
    actors.map((a) => {
      const party = parties.get(a.id);
      return [
        a.id,
        party ? participantLabel(a.display_name, party.name, party.person) : a.display_name,
      ];
    }),
  );
}

/**
 * The Party each External Participant among `actorIds` is invited for: its Record, its display
 * name now or at `asOf`, and whether its Kind is a person; and the participant's own display name.
 */
export async function participantParties(
  tx: Tx,
  actorIds: readonly string[],
  asOf: Date | null = null,
): Promise<
  Map<string, { recordId: string; name: string | null; person: boolean; displayName: string }>
> {
  if (actorIds.length === 0) return new Map();
  const found = await rows<{
    actor_id: string;
    party_record_id: string;
    person: boolean;
    display_name: string;
  }>(
    tx,
    sql`SELECT ep.actor_id, ep.party_record_id, a.display_name,
               EXISTS (SELECT 1 FROM attribute_values v JOIN attributes a ON a.id = v.attribute_id
                        WHERE v.record_id = ep.party_record_id AND a.slug = ${PARTY.kind.slug} AND a.is_builtin
                          AND v.active_until IS NULL AND v.value->>'option_id' = ${PARTY.kind.person}) AS person
          FROM external_participants ep JOIN actors a ON a.id = ep.actor_id
         WHERE ep.actor_id = ANY(${uuidArray(actorIds)})`,
  );
  const names = await recordDisplayNames(
    tx,
    found.map((f) => ({ record_id: f.party_record_id, number: 0 })),
    asOf,
  );
  return new Map(
    found.map((f) => [
      f.actor_id,
      {
        recordId: f.party_record_id,
        name: names.text(f.party_record_id),
        person: f.person,
        displayName: f.display_name,
      },
    ]),
  );
}

/** The Member who invited an External Participant, while they are an active Member; null after. */
export const inviterOf = (tx: Tx, actorId: string) =>
  one<{ display_name: string; email: string }>(
    tx,
    sql`SELECT a.display_name, m.email FROM external_participants ep
          JOIN members m ON m.actor_id = ep.created_by_actor_id AND m.status = 'active'
          JOIN actors a ON a.id = m.actor_id AND a.disabled_at IS NULL
         WHERE ep.actor_id = ${actorId}`,
  );
