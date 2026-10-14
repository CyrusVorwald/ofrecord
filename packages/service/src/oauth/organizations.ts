import type { Db } from "@ofrecord/db";
import { sql } from "drizzle-orm";
import { type BoundSession, one, rows, withSession } from "../session/index.ts";

/**
 * The Organizations the signed-in person is an active Member of, by the identity they signed in
 * with, for the MCP consent page's chooser (ADR 0013, section 9, Clients), as Slack's and Attio's
 * workspace pickers list a person's workspaces. Read with no Actor and no Organization bound, under
 * the policy that shows an identity its own memberships and nothing else.
 */
export async function organizationsOf(
  db: Db,
  session: BoundSession,
): Promise<{ slug: string; name: string }[]> {
  const me = await withSession(db, session, (tx) =>
    one<{ idp_issuer: string; idp_subject: string }>(
      tx,
      sql`SELECT idp_issuer, idp_subject FROM members WHERE actor_id = ${session.actorId}`,
    ),
  );
  if (!me) return [];
  return withSession(db, { idpIssuer: me.idp_issuer, idpSubject: me.idp_subject }, (tx) =>
    rows<{ slug: string; name: string }>(
      tx,
      sql`SELECT slug, name FROM organizations ORDER BY name, slug`,
    ),
  );
}
