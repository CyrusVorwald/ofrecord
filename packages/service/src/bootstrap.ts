import type { Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import type { IdentityClaims } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { reprojectOpenCases } from "./cases/projections.ts";
import { invalid, notFound } from "./errors.ts";
import { builtinRoles } from "./permissions.ts";
import type { Scope } from "./scope.ts";
import { type BoundSession, one, rows, type Tx, withSession } from "./session/index.ts";
import { jsonb, textArray } from "./sql.ts";

/**
 * Creating an Organization and provisioning Members are not registry operations: the first happens
 * before any session exists and the second from sign-in claims (docs/tenancy-and-authorization.md).
 * The built-in Roles live in permissions.ts, where the System's permissions read them.
 */
export { builtinRoles };

/** The built-in Party Object (docs/data-model.md). */
const partyAttributes: {
  slug: string;
  name: string;
  type: string;
  multi?: true;
  config?: unknown;
}[] = [
  { slug: "name", name: "Name", type: "text" },
  {
    slug: "kind",
    name: "Kind",
    type: "select",
    config: {
      options: [
        { id: "person", label: "Person" },
        { id: "organization", label: "Organization" },
      ],
    },
  },
  { slug: "email", name: "Email", type: "email", multi: true },
  { slug: "phone", name: "Phone", type: "phone", multi: true },
  { slug: "address", name: "Address", type: "location" },
  { slug: "external_id", name: "External id", type: "text" },
];

export interface CreateOrganizationInput {
  name: string;
  slug: string;
  project: { name: string; slug: string };
  admin: { email: string; displayName: string; issuer?: string; subject?: string };
  now: Date;
}

export interface CreatedOrganization {
  organizationId: string;
  systemActorId: string;
  projectId: string;
  partyObjectId: string;
  admin: { actorId: string; memberId: string };
  roles: Record<keyof typeof builtinRoles, string>;
}

export async function createOrganization(
  db: Db,
  input: CreateOrganizationInput,
): Promise<CreatedOrganization> {
  const organizationId = uuidv7();
  const systemActorId = uuidv7();
  const session: BoundSession = { organizationId, actorId: systemActorId };
  return withSession(db, session, async (tx) => {
    const by = systemActorId;
    await tx.execute(
      sql`INSERT INTO organizations (id, name, slug, system_actor_id, created_by_actor_id)
          VALUES (${organizationId}, ${input.name}, ${input.slug}, ${systemActorId}, ${by})`,
    );
    await tx.execute(
      sql`INSERT INTO actors (id, organization_id, kind, display_name, created_by_actor_id)
          VALUES (${systemActorId}, ${organizationId}, 'system', 'System', ${by})`,
    );
    const roles = {} as Record<keyof typeof builtinRoles, string>;
    for (const [name, permissions] of Object.entries(builtinRoles)) {
      const id = uuidv7();
      roles[name as keyof typeof builtinRoles] = id;
      await tx.execute(
        sql`INSERT INTO roles (id, organization_id, name, permissions, is_builtin, created_by_actor_id)
            VALUES (${id}, ${organizationId}, ${name}, ${textArray(permissions)}, true, ${by})`,
      );
    }
    const partyObjectId = uuidv7();
    await tx.execute(
      sql`INSERT INTO objects (id, organization_id, project_id, name, plural_name, slug, is_builtin, created_by_actor_id)
          VALUES (${partyObjectId}, ${organizationId}, NULL, 'Party', 'Parties', 'party', true, ${by})`,
    );
    for (const a of partyAttributes) {
      await tx.execute(
        sql`INSERT INTO attributes (id, organization_id, project_id, owner_kind, object_id, name, slug, type, is_multi_value, is_builtin, config, created_by_actor_id)
            VALUES (${uuidv7()}, ${organizationId}, NULL, 'object', ${partyObjectId}, ${a.name}, ${a.slug}, ${a.type}, ${a.multi === true}, true, ${jsonb(a.config ?? {})}, ${by})`,
      );
    }
    const projectId = uuidv7();
    await tx.execute(
      sql`INSERT INTO projects (id, organization_id, name, slug, created_by_actor_id)
          VALUES (${projectId}, ${organizationId}, ${input.project.name}, ${input.project.slug}, ${by})`,
    );
    const admin = await insertMember(tx, {
      organizationId,
      by,
      email: input.admin.email,
      displayName: input.admin.displayName,
      ...(input.admin.issuer && input.admin.subject
        ? { issuer: input.admin.issuer, subject: input.admin.subject, status: "active" as const }
        : { status: "invited" as const }),
      grants: [{ roleId: roles.Admin, projectId: null }],
      now: input.now,
    });
    return { organizationId, systemActorId, projectId, partyObjectId, admin, roles };
  });
}

export interface MemberInput {
  email: string;
  displayName: string;
  /** The clock's time, for the repair that tells an active Member of waiting work. */
  now: Date;
  issuer?: string;
  subject?: string;
  status?: "invited" | "active";
  /** Role grants, Organization-wide when `projectId` is null. */
  grants: { roleId: string; projectId: string | null }[];
}

/**
 * An invited Member has no claims yet; the placeholders keep `(issuer, subject)` unique per
 * Organization and stay non-empty, since the pre-session policy reads settings through NULLIF.
 */
const placeholder = (email: string) => ({ issuer: "invited", subject: email.toLowerCase() });

/**
 * An active Member is eligible at once: the open Cases their grants reach learn of them, every
 * Project's when one grant is Organization-wide. Nothing happens without grants.
 */
async function reprojectForGrants(
  tx: Tx,
  scope: Scope,
  grants: { projectId: string | null }[],
): Promise<void> {
  if (grants.length === 0) return;
  await reprojectOpenCases(
    tx,
    scope,
    grants.some((g) => g.projectId === null) ? null : grants.map((g) => g.projectId as string),
  );
}

type ClaimedMember = { id: string; actor_id: string; email: string; status: string };

/** The Member holding these claims, read under a session bound to them before any Actor is. */
const memberByClaims = (
  db: Db,
  organizationId: string,
  claims: { issuer: string; subject: string },
) =>
  withSession(db, { organizationId, idpIssuer: claims.issuer, idpSubject: claims.subject }, (tx) =>
    one<ClaimedMember>(
      tx,
      sql`SELECT id, actor_id, email, status FROM members WHERE idp_issuer = ${claims.issuer} AND idp_subject = ${claims.subject}`,
    ),
  );

async function insertMember(
  tx: Tx,
  input: MemberInput & { organizationId: string; by: string },
): Promise<{ actorId: string; memberId: string }> {
  const actorId = uuidv7();
  const memberId = uuidv7();
  const claims =
    input.issuer && input.subject
      ? { issuer: input.issuer, subject: input.subject }
      : placeholder(input.email);
  await tx.execute(
    sql`INSERT INTO actors (id, organization_id, kind, display_name, created_by_actor_id)
        VALUES (${actorId}, ${input.organizationId}, 'member', ${input.displayName}, ${input.by})`,
  );
  await tx.execute(
    sql`INSERT INTO members (id, organization_id, actor_id, email, idp_issuer, idp_subject, status, created_by_actor_id)
        VALUES (${memberId}, ${input.organizationId}, ${actorId}, ${input.email}, ${claims.issuer}, ${claims.subject}, ${input.status ?? "invited"}, ${input.by})`,
  );
  for (const g of input.grants) {
    await tx.execute(
      sql`INSERT INTO role_grants (id, organization_id, member_id, role_id, project_id, created_by_actor_id)
          VALUES (${uuidv7()}, ${input.organizationId}, ${memberId}, ${g.roleId}, ${g.projectId}, ${input.by})`,
    );
  }
  if (input.status === "active") {
    await reprojectForGrants(
      tx,
      { organizationId: input.organizationId, actorId: input.by, now: input.now },
      input.grants,
    );
  }
  return { actorId, memberId };
}

/** Invites a Member under a bound session that holds `org.members.manage`; the API checks that. */
export async function createMember(
  db: Db,
  session: BoundSession,
  input: MemberInput,
): Promise<{ actorId: string; memberId: string }> {
  return withSession(db, session, (tx) =>
    insertMember(tx, { ...input, organizationId: session.organizationId, by: session.actorId }),
  );
}

/**
 * Grants Roles to an existing Member where no unrevoked identical grant exists, and re-projects the
 * open Cases the new grants reach when the Member is active, as inviting one does. Returns how many
 * grants were added; running it again adds none. The seed uses it on a Member already invited.
 */
export async function ensureRoleGrants(
  db: Db,
  session: BoundSession,
  memberId: string,
  grants: { roleId: string; projectId: string | null }[],
  now: Date,
): Promise<number> {
  return withSession(db, session, async (tx) => {
    const added: { roleId: string; projectId: string | null }[] = [];
    for (const g of grants) {
      const inserted = await rows<{ id: string }>(
        tx,
        sql`INSERT INTO role_grants (id, organization_id, member_id, role_id, project_id, created_by_actor_id)
            SELECT ${uuidv7()}, ${session.organizationId}, ${memberId}, ${g.roleId}, ${g.projectId}, ${session.actorId}
             WHERE NOT EXISTS (
               SELECT 1 FROM role_grants
                WHERE member_id = ${memberId} AND role_id = ${g.roleId}
                  AND project_id IS NOT DISTINCT FROM ${g.projectId}::uuid AND revoked_at IS NULL)
            RETURNING id`,
      );
      if (inserted.length) added.push(g);
    }
    const member = await one<{ status: string }>(
      tx,
      sql`SELECT status FROM members WHERE id = ${memberId}`,
    );
    if (member?.status === "active") {
      await reprojectForGrants(
        tx,
        { organizationId: session.organizationId, actorId: session.actorId, now },
        added,
      );
    }
    return added.length;
  });
}

export interface SignedIn {
  session: BoundSession;
  actor: { id: string; kind: "member"; displayName: string };
  member: { id: string; email: string };
}

/** The Organization a slug names, read before any session exists; null when there is none. */
export async function findOrganization(
  db: Db,
  organizationSlug: string,
): Promise<{ id: string; slug: string; name: string; systemActorId: string } | null> {
  const found = await withSession(db, { organizationSlug }, (tx) =>
    one<{ id: string; slug: string; name: string; system_actor_id: string }>(
      tx,
      sql`SELECT id, slug, name, system_actor_id FROM organizations WHERE slug = ${organizationSlug}`,
    ),
  );
  return found
    ? { id: found.id, slug: found.slug, name: found.name, systemActorId: found.system_actor_id }
    : null;
}

/**
 * Resolves sign-in claims to a Member of the Organization named by slug, without a session
 * (docs/tenancy-and-authorization.md, settings that serve pages with no session yet). A Member
 * invited by email is matched on the email the first time and takes the claims.
 */
export async function signIn(
  db: Db,
  input: {
    organizationSlug: string;
    claims: IdentityClaims;
    /** The clock's time, for the repair that tells an invited Member of waiting work. */
    now: Date;
  },
): Promise<SignedIn> {
  const organization = await findOrganization(db, input.organizationSlug);
  if (!organization) throw notFound("That organization was not found.");
  const { issuer, subject, emailVerified } = input.claims;
  // Only an address the provider vouches for may take an invitation.
  const email = emailVerified === true ? input.claims.email : undefined;
  let member = await memberByClaims(db, organization.id, { issuer, subject });
  const invitation = !member && email ? placeholder(email) : undefined;
  const invited = invitation && (await memberByClaims(db, organization.id, invitation));
  if (invitation) {
    // Taken only while it is still the invitation, so two sign-ins that read it take it once.
    const taken =
      invited &&
      (await withSession(
        db,
        { organizationId: organization.id, actorId: invited.actor_id },
        async (tx) => {
          const claimed = await one<{ id: string }>(
            tx,
            sql`UPDATE members SET idp_issuer = ${issuer}, idp_subject = ${subject}, status = 'active'
             WHERE id = ${invited.id} AND status = 'invited'
               AND idp_issuer = ${invitation.issuer} AND idp_subject = ${invitation.subject} RETURNING id`,
          );
          if (!claimed) return false;
          // An active Member is eligible at once: open Cases learn of them as `insertMember` does.
          const grants = await rows<{ projectId: string | null }>(
            tx,
            sql`SELECT project_id AS "projectId" FROM role_grants WHERE member_id = ${invited.id} AND revoked_at IS NULL`,
          );
          await reprojectForGrants(
            tx,
            { organizationId: organization.id, actorId: invited.actor_id, now: input.now },
            grants,
          );
          return true;
        },
      ));
    // Another sign-in of the same person may have taken it, before this one read it or after.
    member =
      invited && taken
        ? { ...invited, status: "active" }
        : await memberByClaims(db, organization.id, { issuer, subject });
  }
  if (!member) throw notFound("No member of that organization matches this sign-in.");
  if (member.status === "removed")
    throw notFound("No member of that organization matches this sign-in.");
  if (member.status === "invited") throw invalid("This invitation has not been accepted yet.");
  const session: BoundSession = { organizationId: organization.id, actorId: member.actor_id };
  const actor = await withSession(db, session, (tx) =>
    one<{ display_name: string }>(
      tx,
      sql`SELECT display_name FROM actors WHERE id = ${member.actor_id}`,
    ),
  );
  if (!actor) throw notFound("No member of that organization matches this sign-in.");
  return {
    session,
    actor: { id: member.actor_id, kind: "member", displayName: actor.display_name },
    member: { id: member.id, email: member.email },
  };
}

/** The Member with an address, whatever their status, under a bound session; for operator commands. */
export async function findMemberByEmail(
  db: Db,
  session: BoundSession,
  email: string,
): Promise<{ id: string; status: string } | null> {
  const found = await withSession(db, session, (tx) =>
    one<{ id: string; status: string }>(
      tx,
      sql`SELECT id, status FROM members WHERE lower(email) = ${email.toLowerCase()}`,
    ),
  );
  return found ?? null;
}
