import { randomBytes } from "node:crypto";
import type { Db } from "@ofrecord/db";
import {
  emailDomain,
  isGovernmentAddress,
  isPublicMailbox,
  isThrowawayAddress,
  mailboxOf,
  organizationSlugFrom,
} from "@ofrecord/engine";
import type { IdentityClaims } from "@ofrecord/ports";
import type { Channel, ChecksCeiling, Issue } from "@ofrecord/schemas";
import { isReservedSlug, SignUpForm } from "@ofrecord/schemas/sign-up";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import {
  createOrganization,
  findOrganization,
  type SignedIn,
  signedInAs,
  signIn,
} from "../bootstrap.ts";
import { databaseCode, plainParse } from "../errors.ts";
import { rows, type Tx, withSession } from "../session/index.ts";

/**
 * Self-serve sign-up for the commercial cloud profile (DECISIONS.md, Self-serve sign-up): the
 * identity provider proves the address, by its emailed code or link, before anything is made here;
 * OfRecord then makes the Organization with the person as its first administrator, signed in on
 * that identity, as Linear and Slack make a workspace only after the code. No sign-in of OfRecord's
 * own: the identity port's claims are the only proof (docs/security.md, Self-serve sign-up).
 */

/**
 * Why a verified sign-in cannot make an Organization here: the provider did not vouch for the
 * address; it is a throwaway service's; or it is a government address (.gov, .mil, fed.us, or a state's .us; owner, 22 October), which an assisted install
 * sets up (owner, 21 October).
 */
export type SignUpRefusal = "unverified" | "throwaway" | "government";

/** The address a sign-up may make an Organization for, or why it may not; `blocked` adds a deployment's own throwaway domains. */
export function signUpAddress(
  claims: Pick<IdentityClaims, "email" | "emailVerified">,
  blocked: readonly string[] = [],
): { email: string } | { refused: SignUpRefusal } {
  const email = claims.emailVerified === true ? claims.email?.trim() : undefined;
  if (!email || !emailDomain(email)) return { refused: "unverified" };
  if (isThrowawayAddress(email, blocked)) return { refused: "throwaway" };
  if (isGovernmentAddress(email)) return { refused: "government" };
  return { email };
}

/** Which count a sign-up reached: its identity's, its mailbox's, or its email domain's. */
type SignUpLimit = "identity" | "mailbox" | "domain";

/**
 * The most Organizations a day one identity, one mailbox, and one email domain make (owner, 21
 * October): counted from the Organizations' own rows in the transaction that makes one, under a
 * lock per key, so parallel posts, several API instances, and a restart all count alike.
 */
export const SIGN_UP_PER_DAY: Record<SignUpLimit, number> = { identity: 3, mailbox: 3, domain: 5 };
const DAY_MS = 24 * 60 * 60 * 1000;

export type SignUpOutcome =
  | { refused: SignUpRefusal }
  | { limited: SignUpLimit }
  /** The form's every problem at once, each at its field, and an address to offer instead. */
  | { issues: Issue[]; suggestedSlug?: string }
  /** Made now, or `again` when this sealed sign-up already made it: the second post signs in. */
  | { signedIn: SignedIn; organization: { slug: string; name: string }; again: boolean };

/** How many slugs past the name's own are tried before a random ending is. */
const SLUG_TRIES = 20;

/** The slug after `base`: `base-2` and on, then a random ending, so a run of squatters never refuses. */
const nthSlug = (base: string, n: number) =>
  n === 1
    ? base
    : n <= SLUG_TRIES
      ? `${base}-${n}`
      : `${base.slice(0, 35)}-${randomBytes(3).toString("hex").slice(0, 4)}`;

/** The first slug from `base`, at its `from`th, that no Organization has and none reserves. */
async function freeSlug(db: Db, name: string, from = 1): Promise<string> {
  // A reserved name is moved out of the way first, so its every ending is not reserved too.
  const base = isReservedSlug(name) ? `org-${name}`.slice(0, 40) : name;
  for (let n = from; ; n++) {
    const slug = nthSlug(base, n);
    if (!isReservedSlug(slug) && !(await findOrganization(db, slug))) return slug;
  }
}

/** Thrown inside the creating transaction to roll it back with why. */
class Stopped extends Error {
  readonly why: { limited: SignUpLimit } | { made: string };
  constructor(why: { limited: SignUpLimit } | { made: string }) {
    super("sign-up stopped");
    this.why = why;
  }
}

/**
 * Inside the transaction that makes the Organization, before anything is written: a lock per key,
 * taken in one order so two sign-ups never wait on each other crosswise, then, under the worker's
 * setting, which alone reads every Organization's settings row, whether this sealed sign-up
 * already made one, and how many each key made in the last day.
 */
async function checkLimits(
  tx: Tx,
  keys: { id: string; identity: string; mailbox: string; domain: string | null },
  now: Date,
  perDay: Record<SignUpLimit, number>,
) {
  const locks = [keys.identity, keys.mailbox, keys.domain]
    .flatMap((k, i) => (k ? [`sign-up:${i}:${k}`] : []))
    .sort();
  for (const key of locks)
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
  await tx.execute(sql`SELECT set_config('app.worker', 'on', true)`);
  const [made] = await rows<{ slug: string }>(
    tx,
    sql`SELECT o.slug FROM organization_settings s JOIN organizations o ON o.id = s.organization_id
         WHERE s.sign_up_id = ${keys.id}::uuid`,
  );
  const [counts] = await rows<Record<SignUpLimit, number>>(
    tx,
    sql`SELECT count(*) FILTER (WHERE sign_up_identity = ${keys.identity})::int AS identity,
               count(*) FILTER (WHERE sign_up_mailbox = ${keys.mailbox})::int AS mailbox,
               count(*) FILTER (WHERE sign_up_domain = ${keys.domain})::int AS domain
          FROM organization_settings
         WHERE created_at > ${new Date(now.getTime() - DAY_MS)}
           AND (sign_up_identity = ${keys.identity} OR sign_up_mailbox = ${keys.mailbox}
                OR sign_up_domain = ${keys.domain})`,
  );
  await tx.execute(sql`SELECT set_config('app.worker', '', true)`);
  if (made) throw new Stopped({ made: made.slug });
  const reached = (Object.keys(perDay) as SignUpLimit[]).find(
    (k) => (counts?.[k] ?? 0) >= perDay[k],
  );
  if (reached) throw new Stopped({ limited: reached });
}

const issuesOf = (error: { issues: readonly { path: PropertyKey[]; message: string }[] }) =>
  error.issues.map((i) => ({
    path: i.path.map((p) => (typeof p === "number" ? p : String(p))),
    message: i.message,
    code: "invalid_value" as const,
  }));

/** A sign-up the limits stopped, or one already made by the same sealed sign-up, signed in to it. */
async function stopped(
  db: Db,
  error: Stopped,
  input: { claims: IdentityClaims; now: Date },
): Promise<SignUpOutcome> {
  if ("limited" in error.why) return { limited: error.why.limited };
  const slug = error.why.made;
  const signedIn = await signIn(db, {
    organizationSlug: slug,
    claims: input.claims,
    now: input.now,
  });
  const organization = await findOrganization(db, slug);
  return { signedIn, organization: { slug, name: organization?.name ?? slug }, again: true };
}

/** A typed address another Organization has: said at its field, with the next free one offered. */
async function takenSlug(db: Db, typed: string): Promise<SignUpOutcome> {
  const free = await freeSlug(db, typed, 2);
  const message = `That address is taken. ${free} is free.`;
  return {
    issues: [{ path: ["organization_slug"], message, code: "invalid_value" }],
    suggestedSlug: free,
  };
}

/** The keys a sign-up's limits count it under: its identity, its mailbox, its domain unless public. */
const keysOf = (input: { claims: IdentityClaims; signUpId: string }, email: string) => ({
  id: input.signUpId,
  identity: `${input.claims.issuer} ${input.claims.subject}`,
  mailbox: mailboxOf(email) as string,
  domain: isPublicMailbox(email) ? null : emailDomain(email),
});

/**
 * One try at the Organization under `slug`: its limits checked first and its creation recorded
 * last, both in the transaction that makes it.
 */
async function makeOne(
  db: Db,
  input: {
    claims: IdentityClaims;
    signUpId: string;
    now: Date;
    ceilingSeen: ChecksCeiling;
    channel: Channel;
    perDay?: Record<SignUpLimit, number> | undefined;
  },
  made: {
    name: string;
    slug: string;
    displayName: string;
    email: string;
    /** The time zone its working calendar counts in, as the form chose (owner, 22 October). */
    timeZone: string;
    keys: { id: string; identity: string; mailbox: string; domain: string | null };
  },
): Promise<SignUpOutcome> {
  const created = await createOrganization(db, {
    name: made.name,
    slug: made.slug,
    admin: {
      email: made.email,
      displayName: made.displayName,
      issuer: input.claims.issuer,
      subject: input.claims.subject,
    },
    now: input.now,
    ceilingSeen: input.ceilingSeen,
    timeZone: made.timeZone,
    signUp: {
      ...made.keys,
      before: (tx) => checkLimits(tx, made.keys, input.now, input.perDay ?? SIGN_UP_PER_DAY),
      after: async (tx, org) => {
        const scope = {
          organizationId: org.organizationId,
          actorId: org.systemActorId,
          now: input.now,
        };
        await audit(tx, scope, {
          kind: "organization.created",
          actorId: org.admin.actorId,
          channel: input.channel,
          detail: {
            how: "sign_up",
            email_domain: emailDomain(made.email),
            sign_up_id: input.signUpId,
          },
        });
      },
    },
  });
  return {
    signedIn: signedInAs(created.organizationId, {
      id: created.admin.memberId,
      actor_id: created.admin.actorId,
      email: made.email,
      display_name: made.displayName,
    }),
    organization: { slug: made.slug, name: made.name },
    again: false,
  };
}

/**
 * Makes the Organization a verified sign-up names, with the person active as its administrator on
 * the identity they signed in with, its creation in its audit log in the same transaction. The
 * sealed sign-up's id is spent by it: a second post of the same sign-up signs in to the one made.
 * The slug is the one typed, tried once, else the name's or the next free one.
 */
export async function signUp(
  db: Db,
  input: {
    claims: IdentityClaims;
    form: unknown;
    /** The sealed sign-up's own id, made when the provider answered. */
    signUpId: string;
    now: Date;
    ceilingSeen: ChecksCeiling;
    channel: Channel;
    /** The deployment's own throwaway domains, beside the vendored list. */
    blocked?: readonly string[];
    /** Organizations a day per key; the owner's unless the profile raises them. */
    perDay?: Record<SignUpLimit, number>;
  },
): Promise<SignUpOutcome> {
  const address = signUpAddress(input.claims, input.blocked);
  if ("refused" in address) return address;
  const parsed = SignUpForm.safeParse(input.form, plainParse);
  if (!parsed.success) return { issues: issuesOf(parsed.error) };
  const {
    organization_name: name,
    organization_slug: typed,
    display_name: displayName,
    time_zone: timeZone,
  } = parsed.data;
  const base = organizationSlugFrom(name);
  const keys = keysOf(input, address.email);
  for (let n = 1; ; n++) {
    const slug = typed || (await freeSlug(db, base, n));
    try {
      return await makeOne(db, input, {
        name,
        slug,
        displayName,
        email: address.email,
        timeZone,
        keys,
      });
    } catch (error) {
      if (error instanceof Stopped) return stopped(db, error, input);
      // Another Organization took the slug between the read and the write.
      if (databaseCode(error) !== "23505") throw error;
      if (typed) return takenSlug(db, typed);
    }
  }
}

/**
 * The Organizations an identity is an active Member of, by name, read with no Actor and no
 * Organization bound, under the policy that shows an identity its own memberships and nothing
 * else: the MCP consent page's chooser, and the sign-up form's "Or open one you are in", as
 * Linear's "Join existing workspace instead" and Slack's workspace list.
 */
export function organizationsOfIdentity(
  db: Db,
  identity: { issuer: string; subject: string },
): Promise<{ slug: string; name: string }[]> {
  return withSession(db, { idpIssuer: identity.issuer, idpSubject: identity.subject }, (tx) =>
    rows<{ slug: string; name: string }>(
      tx,
      sql`SELECT slug, name FROM organizations ORDER BY name, slug`,
    ),
  );
}
