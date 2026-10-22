import type { Db } from "@ofrecord/db";
import { sql } from "drizzle-orm";
import { organizationsOfIdentity } from "../organization/sign-up.ts";
import { type BoundSession, one, withSession } from "../session/index.ts";

/**
 * The Organizations the signed-in person is an active Member of, by the identity they signed in
 * with, for the MCP consent page's chooser (ADR 0013, section 9, Clients), as Slack's and Attio's
 * workspace pickers list a person's workspaces.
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
  return me ? organizationsOfIdentity(db, { issuer: me.idp_issuer, subject: me.idp_subject }) : [];
}
