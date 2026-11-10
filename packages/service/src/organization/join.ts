import { randomBytes } from "node:crypto";
import type { Db } from "@ofrecord/db";
import { sessionSettings } from "@ofrecord/db/session";
import { emailDomain, isPublicMailbox, isThrowawayAddress } from "@ofrecord/engine";
import { domainVerificationRecord, type IdentityClaims } from "@ofrecord/ports";
import type { Channel } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/organization";
import { joinableRole } from "@ofrecord/schemas/permission-text";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { findOrganization, type SignedIn, signedInAs, signIn } from "../bootstrap.ts";
import { databaseCode, invalid, notFound, refused } from "../errors.ts";
import { eventFollowers } from "../event-followers.ts";
import { writeEvents } from "../registry/context.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { one, rows, type Tx, withSession } from "../session/index.ts";
import { NO_LONGER_MANAGES_ORG, permittedOrRefused, record } from "./admin.ts";
import { SIGN_UP_PER_DAY } from "./sign-up.ts";
import { insertMember, memberChanged, nameFromEmail } from "./writes.ts";

/**
 * Joining by email domain (owner, 22 October; review B1 to S3), as Linear's allowed email domains
 * and Slack's approved domains: off until an administrator adds a domain, which lets people in
 * once verified, by its DNS TXT record or, for a domain on no public list, by the administrator's
 * own verified address there, as Linear verifies an allowed domain by an address at it and claims
 * one by a TXT record. A free or public mail service's domain, or a throwaway one, is never added,
 * and a verified domain belongs to one organization alone. Anyone signing in with a verified
 * address there may then join from the sign-up page, granted the organization's join role, never
 * one that manages anything. The sign-up's checks and limits hold: the provider vouches for the
 * address, its identity gains at most as many memberships a day as it may make organizations, a
 * domain lets in at most `JOIN_PER_DOMAIN_PER_DAY` a day, a removed address stays out, and an
 * invited one takes its invitation.
 */

/** How many people one domain lets join one organization a day, against a list run through it. */
const JOIN_PER_DOMAIN_PER_DAY = 50;

const DAY_MS = 24 * 60 * 60 * 1000;

/** A domain anyone may have an address at, or a throwaway one: never a proof of an organization. */
const publicDomain = (domain: string, blocked: readonly string[]) =>
  isPublicMailbox(`x@${domain}`) || isThrowawayAddress(`x@${domain}`, blocked);

/** The domain of an address that may join or vouch, or null for a public or throwaway one. */
const vouchedDomain = (email: string | undefined, blocked: readonly string[]) => {
  const domain = email ? emailDomain(email) : null;
  return domain && !publicDomain(domain, blocked) ? domain : null;
};

interface DomainRow {
  domain: string;
  dns_token: string;
  verified_by: "address" | "dns" | null;
  verified_at: Date | null;
}

/** The caller's own address's domain, theirs to vouch for: their sign-in verified the address. */
async function ownDomain(ctx: OperationContext): Promise<string | null> {
  const member = await one<{ email: string }>(
    ctx.tx,
    sql`SELECT email FROM members WHERE actor_id = ${ctx.actor.id} AND status = 'active'`,
  );
  return vouchedDomain(member?.email, ctx.defaults.sign_up.blocked_domains);
}

const domainRows = (tx: Tx) =>
  rows<DomainRow>(
    tx,
    sql`SELECT domain, dns_token, verified_by, verified_at FROM join_domains ORDER BY domain`,
  );

const roleIdOf = async (tx: Tx) =>
  (
    await one<{ role_id: string | null }>(
      tx,
      sql`SELECT join_role_id AS role_id FROM organization_settings`,
    )
  )?.role_id ?? null;

async function joinState(ctx: OperationContext) {
  return {
    domains: (await domainRows(ctx.tx)).map((d) => ({
      domain: d.domain,
      verified_by: d.verified_by,
      verified_at: d.verified_at?.toISOString() ?? null,
      record: domainVerificationRecord(d.dns_token),
    })),
    role_id: await roleIdOf(ctx.tx),
    own_domain: await ownDomain(ctx),
    offered: ctx.defaults.sign_up.offered,
    dns: ctx.ports.domainRecords !== undefined,
  };
}

/** What the audit log keeps of who may join: the verified domains and the role, by name. */
async function joinAudited(tx: Tx) {
  const verified = (await domainRows(tx)).filter((d) => d.verified_at).map((d) => d.domain);
  const roleId = await roleIdOf(tx);
  const role = roleId
    ? await one<{ name: string }>(tx, sql`SELECT name FROM roles WHERE id = ${roleId}`)
    : null;
  return { domains: verified, role: role?.name ?? null };
}

/** Records a change of who may join, when one happened. */
async function recordJoin(ctx: OperationContext, before: Awaited<ReturnType<typeof joinAudited>>) {
  const after = await joinAudited(ctx.tx);
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  await record(ctx, "settings.changed", "organization", ctx.session.organizationId, {
    setting: "join_domains",
    from: before,
    to: after,
  });
}

/** A role people who join may be granted: never one that administers or manages (review S3). */
async function checkJoinRole(ctx: OperationContext, roleId: string) {
  const role = await one<{ name: string; permissions: string[] }>(
    ctx.tx,
    sql`SELECT name, permissions FROM roles WHERE id = ${roleId}`,
  );
  if (!role) throw notFound("That role was not found.");
  if (!joinableRole(role.permissions)) {
    const message = `People who join cannot be granted ${role.name}, which manages or administers. Choose a role that only takes part.`;
    throw invalid(message, [{ path: ["role_id"], message }]);
  }
  // The trigger refuses a caller demoted while this waited on the settings row (review R4-2).
  await permittedOrRefused(
    ctx.tx.execute(sql`UPDATE organization_settings SET join_role_id = ${roleId}`),
    NO_LONGER_MANAGES_ORG,
  );
}

const taken = (domain: string) =>
  refused({
    code: "join-domain-taken",
    message: `${domain} already lets people join another organization. Ask OfRecord's support if it is yours.`,
  });

/** Whether another organization verified `domain`, read across organizations by the worker's setting. */
async function verifiedElsewhere(ctx: OperationContext, domain: string) {
  await ctx.tx.execute(sql`SELECT set_config('app.worker', 'on', true)`);
  const found = await one<{ organization_id: string }>(
    ctx.tx,
    sql`SELECT organization_id FROM join_domains WHERE domain = ${domain} AND verified_at IS NOT NULL
         AND organization_id <> ${ctx.session.organizationId}`,
  );
  await ctx.tx.execute(sql`SELECT set_config('app.worker', '', true)`);
  return found !== null && found !== undefined;
}

/** A write the domain's one-organization index refused, said as the refusal it is. */
async function claimed<T>(domain: string, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (databaseCode(error) === "23505") throw taken(domain);
    throw error;
  }
}

const getJoinDomains = implement(contracts.getJoinDomains, {
  scope: "organization",
  handler: (ctx) => joinState(ctx),
});

const addJoinDomain = implement(contracts.addJoinDomain, {
  scope: "organization",
  async handler(ctx, input) {
    const { domain } = input;
    if (publicDomain(domain, ctx.defaults.sign_up.blocked_domains))
      throw refused({
        code: "join-domain-public",
        message: `${domain} is a public mail service's: anyone may have an address there, so it cannot let people join.`,
      });
    const before = await joinAudited(ctx.tx);
    if (input.role_id) await checkJoinRole(ctx, input.role_id);
    else if (!(await roleIdOf(ctx.tx)))
      throw invalid("Choose the role people who join get.", [
        { path: ["role_id"], message: "Choose the role people who join get." },
      ]);
    const own = (await ownDomain(ctx)) === domain;
    if (own && (await verifiedElsewhere(ctx, domain))) throw taken(domain);
    await claimed(domain, () =>
      ctx.tx.execute(
        sql`INSERT INTO join_domains (id, organization_id, domain, dns_token, verified_by, verified_at, created_by_actor_id)
            VALUES (gen_random_uuid(), ${ctx.session.organizationId}, ${domain}, ${randomBytes(16).toString("hex")},
                    ${own ? "address" : null}, ${own ? ctx.now : null}, ${ctx.actor.id})
            ON CONFLICT (organization_id, domain) DO NOTHING`,
      ),
    );
    await recordJoin(ctx, before);
    return joinState(ctx);
  },
});

const verifyJoinDomain = implement(contracts.verifyJoinDomain, {
  scope: "organization",
  async handler(ctx, input) {
    const { domain } = input;
    const row = await one<DomainRow>(
      ctx.tx,
      sql`SELECT domain, dns_token, verified_by, verified_at FROM join_domains WHERE domain = ${domain} FOR UPDATE`,
    );
    if (!row) throw notFound(`${domain} is not one of this organization's domains.`);
    if (row.verified_at) return joinState(ctx);
    const port = ctx.ports.domainRecords;
    if (!port)
      throw refused({
        code: "join-domain-unverified",
        message:
          "This deployment cannot look up DNS records. An administrator whose own address is at the domain can add it instead.",
      });
    const expected = domainVerificationRecord(row.dns_token);
    let found: string[];
    try {
      found = await port.txt(domain);
    } catch {
      throw refused({
        code: "join-domain-unverified",
        message: `${domain}'s DNS records could not be looked up just now. Try again in a minute.`,
      });
    }
    if (!found.includes(expected))
      throw refused({
        code: "join-domain-unverified",
        message: `No TXT record ${expected} is at ${domain} yet. A new record can take up to an hour to be seen.`,
      });
    if (await verifiedElsewhere(ctx, domain)) throw taken(domain);
    const before = await joinAudited(ctx.tx);
    await claimed(domain, () =>
      ctx.tx.execute(
        sql`UPDATE join_domains SET verified_by = 'dns', verified_at = ${ctx.now} WHERE domain = ${domain}`,
      ),
    );
    await recordJoin(ctx, before);
    return joinState(ctx);
  },
});

const removeJoinDomain = implement(contracts.removeJoinDomain, {
  scope: "organization",
  async handler(ctx, input) {
    const before = await joinAudited(ctx.tx);
    await ctx.tx.execute(sql`DELETE FROM join_domains WHERE domain = ${input.domain}`);
    await recordJoin(ctx, before);
    return { id: input.domain, deleted: true as const };
  },
});

const updateJoinRole = implement(contracts.updateJoinRole, {
  scope: "organization",
  async handler(ctx, input) {
    const before = await joinAudited(ctx.tx);
    await checkJoinRole(ctx, input.role_id);
    await recordJoin(ctx, before);
    return joinState(ctx);
  },
});

export const joinOperations = [
  getJoinDomains,
  addJoinDomain,
  verifyJoinDomain,
  removeJoinDomain,
  updateJoinRole,
];

/** An organization a verified address may join, by its slug and name. */
export interface Joinable {
  slug: string;
  name: string;
}

/** The organization that verified `domain` and chose a join role, read by the worker's setting. */
const holderOf = (db: Db, domain: string) =>
  withSession(db, { worker: true }, (tx) =>
    one<{ id: string; slug: string; name: string; system_actor_id: string }>(
      tx,
      sql`SELECT o.id, o.slug, o.name, o.system_actor_id FROM join_domains d
            JOIN organizations o ON o.id = d.organization_id
            JOIN organization_settings s ON s.organization_id = o.id
           WHERE d.domain = ${domain} AND d.verified_at IS NOT NULL AND s.join_role_id IS NOT NULL`,
    ),
  );

/** Who the address already is in the organization: the member by this sign-in, else by the address. */
async function standing(tx: Tx, claims: { issuer: string; subject: string }, email: string) {
  const own = await one<{ status: string }>(
    tx,
    sql`SELECT status FROM members WHERE idp_issuer = ${claims.issuer} AND idp_subject = ${claims.subject}`,
  );
  if (own) return own.status === "removed" ? "removed" : "member";
  const byAddress = await rows<{ status: string }>(
    tx,
    sql`SELECT status FROM members WHERE lower(email) = ${email.toLowerCase()}`,
  );
  const statuses = new Set(byAddress.map((m) => m.status));
  if (statuses.has("invited")) return "invited";
  if (statuses.has("active")) return "elsewhere";
  if (statuses.has("removed")) return "removed";
  return "new";
}

type Standing = Awaited<ReturnType<typeof standing>>;

/**
 * The organization a verified sign-in's address may join that it is not yet in: the one that holds
 * its domain, less one it was removed from or is a member of by another sign-in. One that invited
 * the address is offered, and joining it takes the invitation.
 */
export async function joinableOrganizations(
  db: Db,
  claims: Pick<IdentityClaims, "email" | "emailVerified" | "issuer" | "subject">,
  blocked: readonly string[] = [],
): Promise<Joinable[]> {
  const domain = claims.emailVerified === true ? vouchedDomain(claims.email, blocked) : null;
  if (!domain || !claims.email) return [];
  const holder = await holderOf(db, domain);
  if (!holder) return [];
  const email = claims.email;
  const now = await withSession(
    db,
    { organizationId: holder.id, actorId: holder.system_actor_id },
    (tx) => standing(tx, claims, email),
  );
  return now === "new" || now === "invited" ? [{ slug: holder.slug, name: holder.name }] : [];
}

export type JoinOutcome =
  | { signedIn: SignedIn; organization: Joinable }
  | { refused: "not-joinable" | "removed" | "elsewhere" }
  | { limited: "identity" | "domain" };

/** Thrown inside the joining transaction to roll it back with what to answer instead. */
class Answer extends Error {
  readonly outcome: Standing | "not-joinable" | "identity" | "domain";
  constructor(outcome: Answer["outcome"]) {
    super("join stopped");
    this.outcome = outcome;
  }
}

/** Runs `count` with the identity's own setting, which reads its member rows in every organization. */
async function asIdentity<T>(
  tx: Tx,
  identity: { issuer: string; subject: string },
  bound: { organizationId: string; actorId: string },
  count: () => Promise<T>,
): Promise<T> {
  const set = (settings: [string, string][]) =>
    tx.execute(
      sql`SELECT set_config(key, value, true) FROM json_each_text(${JSON.stringify(Object.fromEntries(settings))}::json)`,
    );
  await set(sessionSettings({ idpIssuer: identity.issuer, idpSubject: identity.subject }));
  try {
    return await count();
  } finally {
    await set(sessionSettings(bound));
  }
}

/** What one join needs once the organization, the domain, and the address are known. */
interface Joining {
  organizationId: string;
  systemActorId: string;
  domain: string;
  email: string;
  displayName: string;
  identity: { issuer: string; subject: string };
  now: Date;
  channel: Channel;
  perDay: number;
  perDomain: number;
}

/** The identity's memberships and the domain's joins of the last day, within their limits. */
async function checkJoinLimits(tx: Tx, j: Joining) {
  const bound = { organizationId: j.organizationId, actorId: j.systemActorId };
  const since = new Date(j.now.getTime() - DAY_MS);
  const mine = await asIdentity(tx, j.identity, bound, () =>
    one<{ n: number }>(tx, sql`SELECT count(*)::int AS n FROM members WHERE created_at > ${since}`),
  );
  if ((mine?.n ?? 0) >= j.perDay) throw new Answer("identity");
  const joined = await one<{ n: number }>(
    tx,
    sql`SELECT count(*)::int AS n FROM members
         WHERE created_by_actor_id = ${j.systemActorId} AND created_at > ${since}
           AND lower(email) LIKE ${`%@${j.domain}`}`,
  );
  if ((joined?.n ?? 0) >= j.perDomain) throw new Answer("domain");
}

/**
 * The joining transaction, under the sign-up's lock on the identity and a lock on the domain, taken
 * in one order so none waits crosswise: who the address already is, the day's limits, then the
 * member, its grant of the join role across the organization, `member.joined`, and the
 * Organization's `member.changed`.
 */
async function joinIn(tx: Tx, j: Joining) {
  for (const key of [
    `join:${j.organizationId}:${j.domain}`,
    `sign-up:0:${j.identity.issuer} ${j.identity.subject}`,
  ])
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
  const settings = await one<{ role_id: string | null }>(
    tx,
    sql`SELECT s.join_role_id AS role_id FROM organization_settings s
         WHERE EXISTS (SELECT 1 FROM join_domains d WHERE d.domain = ${j.domain} AND d.verified_at IS NOT NULL)`,
  );
  const roleId = settings?.role_id;
  if (!roleId) throw new Answer("not-joinable");
  const now = await standing(tx, j.identity, j.email);
  if (now !== "new") throw new Answer(now);
  await checkJoinLimits(tx, j);
  const made = await insertMember(tx, {
    organizationId: j.organizationId,
    by: j.systemActorId,
    email: j.email,
    displayName: j.displayName,
    now: j.now,
    issuer: j.identity.issuer,
    subject: j.identity.subject,
    status: "active",
    grants: [{ roleId, projectId: null }],
  });
  const scope = { organizationId: j.organizationId, actorId: j.systemActorId, now: j.now };
  await audit(tx, scope, {
    kind: "member.joined",
    actorId: made.actorId,
    channel: j.channel,
    subjectKind: "member",
    subjectId: made.memberId,
    detail: { email_domain: j.domain, role_id: roleId },
  });
  // The other Members' Members and Role grants pages read again; written last, as writeEvents asks.
  await writeEvents(tx, scope, [memberChanged(made.memberId, made.actorId)], eventFollowers);
  return made;
}

/** The join's facts: the organization, the domain and the address, and the limits in force. */
const joiningOf = (
  input: {
    claims: IdentityClaims;
    now: Date;
    channel: Channel;
    perDay?: number | undefined;
    perDomain?: number | undefined;
  },
  organization: { id: string; systemActorId: string },
  domain: string,
  email: string,
): Joining => ({
  organizationId: organization.id,
  systemActorId: organization.systemActorId,
  domain,
  email,
  displayName: input.claims.name?.trim() || nameFromEmail(email),
  identity: { issuer: input.claims.issuer, subject: input.claims.subject },
  now: input.now,
  channel: input.channel,
  perDay: input.perDay ?? SIGN_UP_PER_DAY.identity,
  perDomain: input.perDomain ?? JOIN_PER_DOMAIN_PER_DAY,
});

/**
 * Joins the organization `slug` names on a verified sign-in whose address's domain it lets join:
 * an active member on that identity, named by the provider or by the address, granted the join
 * role across the organization, recorded as `member.joined`, in one transaction (`joinIn`). One
 * invited takes the invitation and one a member is signed in, by `signIn`; one removed is
 * refused. A second press finds the member the first made, or loses the insert to it, and signs in.
 */
export async function joinByDomain(
  db: Db,
  input: {
    claims: IdentityClaims;
    slug: string;
    now: Date;
    channel: Channel;
    blocked?: readonly string[];
    perDay?: number;
    perDomain?: number;
  },
): Promise<JoinOutcome> {
  const { claims } = input;
  const email = claims.email;
  const domain = claims.emailVerified === true ? vouchedDomain(email, input.blocked ?? []) : null;
  const found = await findOrganization(db, input.slug);
  const holder = domain ? await holderOf(db, domain) : null;
  if (!found || !email || !domain || holder?.id !== found.id) return { refused: "not-joinable" };
  const organization = { slug: found.slug, name: found.name };
  const signedInThere = async (): Promise<JoinOutcome> => {
    try {
      const signedIn = await signIn(db, { organizationSlug: input.slug, claims, now: input.now });
      return { signedIn, organization };
    } catch {
      return { refused: "not-joinable" };
    }
  };
  const j = joiningOf(input, { id: found.id, systemActorId: found.systemActorId }, domain, email);
  try {
    const member = await withSession(
      db,
      { organizationId: found.id, actorId: found.systemActorId },
      (tx) => joinIn(tx, j),
    );
    return {
      signedIn: signedInAs(found.id, {
        id: member.memberId,
        actor_id: member.actorId,
        email,
        display_name: j.displayName,
      }),
      organization,
    };
  } catch (error) {
    return answered(error, signedInThere);
  }
}

/** What a join that stopped answers: a sign-in, a limit, or a refusal; any other failure throws. */
function answered(error: unknown, signedInThere: () => Promise<JoinOutcome>): Promise<JoinOutcome> {
  const why = error instanceof Answer ? error.outcome : null;
  // Another press made this identity's member, or the address's, first: sign in to it.
  if (why === "member" || why === "invited" || databaseCode(error) === "23505")
    return signedInThere();
  if (why === "identity" || why === "domain") return Promise.resolve({ limited: why });
  if (why === "removed" || why === "elsewhere") return Promise.resolve({ refused: why });
  if (why) return Promise.resolve({ refused: "not-joinable" });
  throw error;
}
