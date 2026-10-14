import type { Db } from "@ofrecord/db";
import { sql } from "drizzle-orm";
import { findOrganization, type SignedIn, signedInAs } from "../bootstrap.ts";
import { notFound } from "../errors.ts";
import { one, withSession } from "../session/index.ts";

/**
 * A sign-in to OfRecord's tab in Teams (ADR 0014, Boundary installs; ADR 0014, Who is signed in): Teams'
 * single sign-on names the person by their Entra tenant and object id, verified by the adapter;
 * the Member is the one whose sign-in through that same tenant recorded the same two claims
 * (`entra_same_tenant`), never one matched by an address. A person who has never signed in to
 * OfRecord through the tenant is refused, and the tab sends them to sign in once in the browser.
 */
export async function signInFromTeamsTab(
  db: Db,
  input: { organizationSlug: string; tenantId: string; objectId: string },
): Promise<SignedIn> {
  const organization = await findOrganization(db, input.organizationSlug);
  if (!organization) throw notFound("That organization was not found.");
  const session = { organizationId: organization.id, actorId: organization.systemActorId };
  const member = await withSession(db, session, (tx) =>
    one<{ id: string; actor_id: string; email: string; display_name: string }>(
      tx,
      sql`SELECT m.id, m.actor_id, m.email, a.display_name
            FROM chat_identities i
            JOIN members m ON m.actor_id = i.actor_id AND m.status = 'active'
            JOIN actors a ON a.id = i.actor_id AND a.disabled_at IS NULL
           WHERE i.platform = 'teams' AND i.basis = 'entra_same_tenant' AND i.revoked_at IS NULL
             AND i.tenant_id = ${input.tenantId} AND i.user_id = ${input.objectId}
           LIMIT 1`,
    ),
  );
  if (!member)
    throw notFound(
      "Sign in to OfRecord once in your browser with your Microsoft account, then open OfRecord in Teams again.",
    );
  return signedInAs(organization.id, member);
}
