import { sql } from "drizzle-orm";
import { rows, type Tx } from "./session/index.ts";
import { uuidArray } from "./sql.ts";

/** A Member who can be told something and can act: active, with an enabled Actor. */
export interface ActiveMember {
  actor_id: string;
  email: string;
  display_name: string;
  /** The Organization's name, for the footer of a notice. */
  organization: string;
}

/**
 * The active Members with enabled Actors among `actorIds`, ordered by Actor. The one definition of
 * "still here" that emailed links, notices, and raised failures share.
 */
export const activeMembers = (tx: Tx, actorIds: readonly string[]): Promise<ActiveMember[]> =>
  actorIds.length === 0
    ? Promise.resolve([])
    : rows<ActiveMember>(
        tx,
        sql`SELECT m.actor_id, m.email, a.display_name, o.name AS organization
              FROM members m
              JOIN actors a ON a.id = m.actor_id
              JOIN organizations o ON o.id = m.organization_id
             WHERE m.status = 'active' AND a.disabled_at IS NULL
               AND m.actor_id = ANY(${uuidArray(actorIds)})
             ORDER BY m.actor_id`,
      );
