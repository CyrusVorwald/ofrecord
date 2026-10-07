import { sql } from "drizzle-orm";
import { rows, type Tx } from "./session/index.ts";
import { textArray, uuidArray } from "./sql.ts";

/** A Member who can be told something: in one of the statuses asked for, with an enabled Actor. */
export interface ActiveMember {
  actor_id: string;
  email: string;
  display_name: string;
  /** The Organization's name, for the footer of a notice. */
  organization: string;
  /** The Organization's slug, for a link to its sign-in. */
  organization_slug: string;
}

/** The Members with enabled Actors among `actorIds` whose status is one of `statuses`, ordered by Actor. */
export const membersIn = (
  tx: Tx,
  actorIds: readonly string[],
  statuses: readonly ("active" | "invited")[],
): Promise<ActiveMember[]> =>
  actorIds.length === 0
    ? Promise.resolve([])
    : rows<ActiveMember>(
        tx,
        sql`SELECT m.actor_id, m.email, a.display_name, o.name AS organization, o.slug AS organization_slug
              FROM members m
              JOIN actors a ON a.id = m.actor_id
              JOIN organizations o ON o.id = m.organization_id
             WHERE m.status = ANY(${textArray(statuses)}) AND a.disabled_at IS NULL
               AND m.actor_id = ANY(${uuidArray(actorIds)})
             ORDER BY m.actor_id`,
      );

/**
 * The active Members with enabled Actors among `actorIds`. The one definition of "still here" that
 * emailed links, notices, and raised failures share.
 */
export const activeMembers = (tx: Tx, actorIds: readonly string[]): Promise<ActiveMember[]> =>
  membersIn(tx, actorIds, ["active"]);

/** Actors' display names by id, as the engine's sentences take them. */
export const actorNames = async (
  tx: Tx,
  actorIds: readonly string[],
): Promise<Record<string, string>> =>
  actorIds.length === 0
    ? {}
    : Object.fromEntries(
        (
          await rows<{ id: string; display_name: string }>(
            tx,
            sql`SELECT id, display_name FROM actors WHERE id = ANY(${uuidArray(actorIds)})`,
          )
        ).map((a) => [a.id, a.display_name]),
      );
