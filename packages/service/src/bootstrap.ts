import type { Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import { isGovernmentAddress } from "@ofrecord/engine";
import type { IdentityClaims } from "@ofrecord/ports";
import type { ChecksCeiling } from "@ofrecord/schemas";
import { type DefaultCalendar, defaultCalendar } from "@ofrecord/schemas/working-calendar";
import { sql } from "drizzle-orm";
import { audit } from "./audit/log.ts";
import { recordEntraIdentity } from "./chat/identities.ts";
import { invalid, notFound } from "./errors.ts";
import { eventFollowers } from "./event-followers.ts";
import { createNotice, noticeKey } from "./notifications/index.ts";
import {
  ensureRole,
  insertMember,
  insertProject,
  type MemberInput,
  memberChanged,
  placeholder,
  reprojectForGrants,
} from "./organization/writes.ts";
import { builtinRoles } from "./permissions.ts";
import { insertAttribute } from "./records/index.ts";
import { PARTY, partyKindOptions } from "./records/party.ts";
import { writeEvents } from "./registry/context.ts";
import { type BoundSession, one, rows, type Tx, withSession } from "./session/index.ts";
import { smallintArray } from "./sql.ts";

/**
 * Creating an Organization and provisioning Members are not registry operations: the first happens
 * before any session exists and the second from sign-in claims (docs/tenancy-and-authorization.md).
 */

/** The built-in Party Object (docs/data-model.md). */
const partyAttributes: {
  slug: string;
  name: string;
  type: string;
  is_required?: true;
  is_multi_value?: true;
  config?: Record<string, unknown>;
}[] = [
  // A Party is named, so none reads as "Party" and no Case about one is titled by nothing (OR-9).
  { slug: "name", name: "Name", type: "text", is_required: true },
  {
    slug: PARTY.kind.slug,
    name: "Kind",
    type: "select",
    config: { options: partyKindOptions },
  },
  { slug: "email", name: "Email", type: "email", is_multi_value: true },
  { slug: "phone", name: "Phone", type: "phone", is_multi_value: true },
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
  /** The check ceiling the profile and the adapter offer now, recorded as told (ceiling-seen.ts). */
  ceilingSeen: ChecksCeiling;
  /**
   * A government body (wave 6, slice F): the operator of an assisted install says so; absent, an
   * administrator at a .gov or .mil address makes one, as such a sign-up goes to an assisted install.
   */
  governmentEntity?: boolean;
  /**
   * The creator's time zone (owner, 22 October), as their browser or the operator's machine says
   * it: the working calendar it is made with counts there, Monday to Friday, with the zone's
   * country's holidays (`defaultCalendar`); UTC when none is given.
   */
  timeZone?: string | undefined;
  /** A calendar of the caller's own, in place of the default, as the test harness's every day. */
  calendar?: DefaultCalendar | undefined;
  /**
   * A self-serve sign-up (wave 7, OWN-2): its sealed id, once only, and the keys its limits count,
   * kept on the settings row; `before` runs first in the transaction that makes the Organization,
   * where sign-up checks its limits under their locks, and `after` last, where it records the
   * Organization's creation, so neither the limits nor the audit row stand apart from it.
   */
  signUp?: {
    id: string;
    identity: string;
    mailbox: string;
    domain: string | null;
    before: (tx: Tx) => Promise<void>;
    after: (tx: Tx, created: CreatedOrganization) => Promise<void>;
  };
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

/** A zone this runtime knows, else UTC: a calendar never counts in a zone nothing can read. */
const knownZone = (zone: string | undefined): string => {
  if (!zone) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return "UTC";
  }
};

/**
 * The new Organization's settings row, with the sign-up that made it, if one did, and the working
 * calendar it is made with (owner, 22 October).
 */
function insertSettings(
  tx: Tx,
  input: CreateOrganizationInput,
  organizationId: string,
  by: string,
) {
  const signUp = input.signUp;
  const calendar = input.calendar ?? defaultCalendar(knownZone(input.timeZone));
  return tx.execute(
    sql`INSERT INTO organization_settings (id, organization_id, profile_ceiling_seen, government_entity,
          sign_up_id, sign_up_identity, sign_up_mailbox, sign_up_domain,
          calendar_time_zone, calendar_working_days, calendar_holidays, created_at, created_by_actor_id)
        VALUES (${uuidv7()}, ${organizationId}, ${input.ceilingSeen},
          ${input.governmentEntity ?? isGovernmentAddress(input.admin.email)},
          ${signUp ? signUp.id : null}::uuid, ${signUp ? signUp.identity : null},
          ${signUp ? signUp.mailbox : null}, ${signUp ? signUp.domain : null},
          ${calendar.time_zone}, ${smallintArray(calendar.working_days)}, ${calendar.holidays},
          ${input.now}, ${by})`,
  );
}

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
    await input.signUp?.before(tx);
    const by = systemActorId;
    await tx.execute(
      sql`INSERT INTO organizations (id, name, slug, system_actor_id, created_by_actor_id)
          VALUES (${organizationId}, ${input.name}, ${input.slug}, ${systemActorId}, ${by})`,
    );
    await tx.execute(
      sql`INSERT INTO actors (id, organization_id, kind, display_name, created_by_actor_id)
          VALUES (${systemActorId}, ${organizationId}, 'system', 'System', ${by})`,
    );
    await insertSettings(tx, input, organizationId, by);
    const scope = { organizationId, actorId: by };
    const roles = {} as Record<keyof typeof builtinRoles, string>;
    for (const [name, permissions] of Object.entries(builtinRoles)) {
      roles[name as keyof typeof builtinRoles] = await ensureRole(
        tx,
        scope,
        name,
        permissions,
        true,
      );
    }
    const partyObjectId = uuidv7();
    await tx.execute(
      sql`INSERT INTO objects (id, organization_id, project_id, name, plural_name, slug, is_builtin, created_by_actor_id)
          VALUES (${partyObjectId}, ${organizationId}, NULL, 'Party', 'Parties', ${PARTY.slug}, true, ${by})`,
    );
    for (const a of partyAttributes) {
      await insertAttribute(tx, scope, null, { ...a, object_id: partyObjectId, is_builtin: true });
    }
    const projectId = input.project ? await insertProject(tx, scope, input.project) : null;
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
    const created = { organizationId, systemActorId, projectId, partyObjectId, admin, roles };
    await input.signUp?.after(tx, created);
    return created;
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
    if (invited)
      await withSession(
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
          await takeProviderName(tx, organization.id, invited, input.claims.name, input.now);
          // An active Member is eligible at once: open Cases learn of them as `insertMember` does.
          const grants = await rows<{ projectId: string | null }>(
            tx,
            sql`SELECT project_id AS "projectId" FROM role_grants WHERE member_id = ${invited.id} AND revoked_at IS NULL`,
          );
          const scope = {
            organizationId: organization.id,
            actorId: invited.actor_id,
            now: input.now,
          };
          await reprojectForGrants(tx, scope, grants);
          // The administrators' Members page reads the active Member, and any name it took, again.
          await writeEvents(
            tx,
            scope,
            [memberChanged(invited.id, invited.actor_id)],
            eventFollowers,
          );
          return true;
        },
      );
    // Read again, with the name it may have taken; another sign-in of the same person may have
    // taken it, before this one read it or after.
    member = await memberByClaims(db, organization.id, { issuer, subject });
  }
  if (!member || member.status === "removed")
    throw notFound("No member of that organization matches this sign-in.");
  if (member.status === "invited") throw invalid("This invitation has not been accepted yet.");
  const entra = input.claims.entra;
  // Signed in through an Entra tenant, the person's Teams account of that tenant is theirs (ADR 0014).
  if (entra) {
    const bound = { organizationId: organization.id, actorId: member.actor_id };
    await withSession(db, bound, (tx) =>
      recordEntraIdentity(tx, { ...bound, now: input.now }, entra),
    );
  }
  return signedInAs(organization.id, member);
}

/**
 * At an invited Member's first sign-in, the identity provider's name in place of one OfRecord made
 * from their address (`nameFromEmail`, owner, 27 October), as Slack and Linear take the profile's
 * name: only where an invitation recorded the name as made from the address (`member.invited`'s
 * `named` false), never once someone wrote one, an invitation that typed it or a rename, and
 * recorded as their own rename, `profile.renamed`, with where it came from.
 */
async function takeProviderName(
  tx: Tx,
  organizationId: string,
  invited: ClaimedMember,
  provided: string | undefined,
  now: Date,
) {
  const name = provided
    ?.replace(/\p{Cc}/gu, " ")
    .trim()
    .slice(0, 200);
  if (!name || name === invited.display_name) return;
  // Only on proof the name is the address's: an invitation that made it so (`named` false), with
  // none that typed one and no rename since. A name with no such record, as the operator's first
  // administrator or an invitation older than the record, is someone's and stays (review R3-S2).
  const record = await one<{ address_made: boolean | null; written: boolean | null }>(
    tx,
    sql`SELECT bool_or(kind = 'member.invited' AND detail->>'named' = 'false') AS address_made,
               bool_or(kind = 'profile.renamed' OR (kind = 'member.invited' AND detail->>'named' = 'true')) AS written
          FROM audit_events WHERE subject_id = ${invited.id}`,
  );
  if (!record?.address_made || record.written) return;
  await tx.execute(
    sql`UPDATE actors SET display_name = ${name} WHERE id = ${invited.actor_id} AND kind = 'member'`,
  );
  await audit(
    tx,
    { organizationId, actorId: invited.actor_id, now },
    {
      kind: "profile.renamed",
      actorId: invited.actor_id,
      channel: "web",
      subjectKind: "member",
      subjectId: invited.id,
      detail: { from: invited.display_name, to: name, source: "identity_provider" },
    },
  );
}

/** A Member signed in to their Organization, as a session is made for them. */
export const signedInAs = (
  organizationId: string,
  member: { id: string; actor_id: string; email: string; display_name: string },
): SignedIn => ({
  session: { organizationId, actorId: member.actor_id },
  actor: { id: member.actor_id, kind: "member", displayName: member.display_name },
  member: { id: member.id, email: member.email },
});
