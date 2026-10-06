import type { Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import type { IdentityClaims } from "@ofrecord/ports";
import { slugOf } from "@ofrecord/schemas/slug";
import { sql } from "drizzle-orm";
import { invalid, notFound, ServiceError, slugTaken } from "./errors.ts";
import { reprojectOpenCases } from "./jobs/kinds/rebuild-projections.ts";
import { createNotice, noticeKey } from "./notifications/index.ts";
import { builtinRoles } from "./permissions.ts";
import type { Scope } from "./scope.ts";
import { type BoundSession, one, rows, type Tx, withSession } from "./session/index.ts";
import { jsonb, textArray } from "./sql.ts";

/**
 * Creating an Organization and provisioning Members are not registry operations: the first happens
 * before any session exists and the second from sign-in claims (docs/tenancy-and-authorization.md).
 */

/**
 * The Role with a name, created with `permissions` when the Organization has none; an existing
 * Role keeps its own. Answers its id.
 */
export async function ensureRole(
  tx: Tx,
  scope: { organizationId: string; actorId: string },
  name: string,
  permissions: readonly string[],
): Promise<string> {
  const existing = await one<{ id: string }>(tx, sql`SELECT id FROM roles WHERE name = ${name}`);
  if (existing) return existing.id;
  const id = uuidv7();
  await tx.execute(
    sql`INSERT INTO roles (id, organization_id, name, permissions, created_by_actor_id)
        VALUES (${id}, ${scope.organizationId}, ${name}, ${textArray(permissions)}, ${scope.actorId})`,
  );
  return id;
}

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
  /** A first Project, when one is named; else a new administrator's first act is "New project". */
  project?: { name: string; slug?: string | undefined };
  admin: { email: string; displayName: string; issuer?: string; subject?: string };
  now: Date;
}

export interface CreatedOrganization {
  organizationId: string;
  systemActorId: string;
  projectId: string | null;
  partyObjectId: string;
  admin: { actorId: string; memberId: string };
  roles: Record<keyof typeof builtinRoles, string>;
}

/** An Organization's slug, which addresses its sign-in. */
export const organizationSlug = /^[a-z][a-z0-9-]*$/;

export async function createOrganization(
  db: Db,
  input: CreateOrganizationInput,
): Promise<CreatedOrganization> {
  if (!organizationSlug.test(input.slug))
    throw invalid(
      "An organization slug is lowercase letters, digits, and dashes, opening with a letter.",
    );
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
    const projectId = input.project
      ? await insertProject(tx, { organizationId, actorId: by }, input.project)
      : null;
    const { issuer, subject } = input.admin;
    const invited = !(issuer && subject);
    const admin = await insertMember(tx, {
      organizationId,
      by,
      email: input.admin.email,
      displayName: input.admin.displayName,
      ...(invited
        ? { status: "invited" as const }
        : { issuer, subject, status: "active" as const }),
      grants: [{ roleId: roles.Admin, projectId: null }],
      now: input.now,
    });
    // An invited administrator is emailed as anyone invited is, by no one in particular.
    if (invited) {
      await createNotice(
        tx,
        { organizationId, actorId: by, now: input.now },
        {
          kind: "invited",
          key: noticeKey.invited(admin.memberId),
          actorId: admin.actorId,
          projectId: null,
          caseId: null,
          assignmentId: null,
        },
      );
    }
    return { organizationId, systemActorId, projectId, partyObjectId, admin, roles };
  });
}

/** A Project, its slug derived from its name when none is given; a taken slug answers 409. */
export async function insertProject(
  tx: Tx,
  scope: { organizationId: string; actorId: string },
  input: { name: string; slug?: string | undefined },
): Promise<string> {
  const slug = input.slug ?? slugOf(input.name, "project");
  const inserted = await one<{ id: string }>(
    tx,
    sql`INSERT INTO projects (id, organization_id, name, slug, created_by_actor_id)
        VALUES (${uuidv7()}, ${scope.organizationId}, ${input.name}, ${slug}, ${scope.actorId})
        ON CONFLICT (organization_id, slug) DO NOTHING RETURNING id`,
  );
  if (!inserted) throw slugTaken("project", slug, null, "");
  return inserted.id;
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
export const placeholder = (email: string) => ({ issuer: "invited", subject: email.toLowerCase() });

/**
 * An active Member's grants re-project the open Cases they reach, every Project's when one grant is
 * Organization-wide, in a job run once the change commits. Nothing happens without grants.
 */
export async function reprojectForGrants(
  tx: Tx,
  scope: Scope,
  grants: { projectId: string | null }[],
): Promise<void> {
  if (grants.length === 0) return;
  await reprojectOpenCases.enqueue(tx, scope, {
    project_ids: grants.some((g) => g.projectId === null)
      ? null
      : grants.map((g) => g.projectId as string),
  });
}

type ClaimedMember = {
  id: string;
  actor_id: string;
  email: string;
  status: string;
  display_name: string;
};

/** The Member holding these claims, read under a session bound to them before any Actor is. */
const memberByClaims = (
  db: Db,
  organizationId: string,
  claims: { issuer: string; subject: string },
) =>
  withSession(db, { organizationId, idpIssuer: claims.issuer, idpSubject: claims.subject }, (tx) =>
    one<ClaimedMember>(
      tx,
      sql`SELECT m.id, m.actor_id, m.email, m.status, a.display_name FROM members m JOIN actors a ON a.id = m.actor_id
           WHERE m.idp_issuer = ${claims.issuer} AND m.idp_subject = ${claims.subject}`,
    ),
  );

export async function insertMember(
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
  await addGrants(
    tx,
    { organizationId: input.organizationId, actorId: input.by, now: input.now },
    memberId,
    input.grants,
  );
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
 * Grants Roles to a Member where no identical grant is in force, and re-projects the open Cases the
 * new grants reach when the Member is active. Answers each grant's row, and whether it was added;
 * running it again adds none. Every grant is written here: inviting, the operations, and the seed.
 */
export async function addGrants(
  tx: Tx,
  scope: Scope,
  memberId: string,
  grants: { roleId: string; projectId: string | null }[],
): Promise<{ id: string; added: boolean }[]> {
  const out: { id: string; added: boolean }[] = [];
  const added: { projectId: string | null }[] = [];
  for (const g of grants) {
    const inserted = await one<{ id: string }>(
      tx,
      sql`INSERT INTO role_grants (id, organization_id, member_id, role_id, project_id, created_by_actor_id)
          VALUES (${uuidv7()}, ${scope.organizationId}, ${memberId}, ${g.roleId}, ${g.projectId}, ${scope.actorId})
          ON CONFLICT DO NOTHING RETURNING id`,
    );
    if (inserted) added.push(g);
    const same = sql`member_id = ${memberId} AND role_id = ${g.roleId}
      AND project_id IS NOT DISTINCT FROM ${g.projectId}::uuid AND revoked_at IS NULL`;
    const id =
      inserted?.id ??
      (await one<{ id: string }>(tx, sql`SELECT id FROM role_grants WHERE ${same}`))?.id;
    if (!id) throw new ServiceError("conflict", "That role grant changed. Try again.");
    out.push({ id, added: inserted !== undefined });
  }
  const member = await one<{ status: string }>(
    tx,
    sql`SELECT status FROM members WHERE id = ${memberId}`,
  );
  if (member?.status === "active") await reprojectForGrants(tx, scope, added);
  return out;
}

/** `addGrants` in a transaction of its own; answers how many were added. For the seed and tests. */
export async function ensureRoleGrants(
  db: Db,
  session: BoundSession,
  memberId: string,
  grants: { roleId: string; projectId: string | null }[],
  now: Date,
): Promise<number> {
  return withSession(db, session, async (tx) => {
    const done = await addGrants(tx, { ...session, now }, memberId, grants);
    return done.filter((g) => g.added).length;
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
  if (!member || member.status === "removed")
    throw notFound("No member of that organization matches this sign-in.");
  if (member.status === "invited") throw invalid("This invitation has not been accepted yet.");
  return {
    session: { organizationId: organization.id, actorId: member.actor_id },
    actor: { id: member.actor_id, kind: "member", displayName: member.display_name },
    member: { id: member.id, email: member.email },
  };
}

/** The Member with an address, whatever their status, under a bound session; for operator commands. */
export async function findMemberByEmail(
  db: Db,
  session: BoundSession,
  email: string,
): Promise<{ id: string } | null> {
  const found = await withSession(db, session, (tx) =>
    one<{ id: string }>(
      tx,
      sql`SELECT id FROM members WHERE lower(email) = ${email.toLowerCase()}`,
    ),
  );
  return found ?? null;
}
