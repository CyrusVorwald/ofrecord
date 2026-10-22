import type { Db } from "@ofrecord/db";
import {
  emailDomain,
  isGovernmentAddress,
  isThrowawayAddress,
  organizationSlugFrom,
} from "@ofrecord/engine";
import type { IdentityClaims } from "@ofrecord/ports";
import type { ChecksCeiling, Issue } from "@ofrecord/schemas";
import { SignUpForm } from "@ofrecord/schemas/sign-up";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { createOrganization, findOrganization, type SignedIn, signedInAs } from "../bootstrap.ts";
import { databaseCode, plainParse } from "../errors.ts";
import { rows, withSession } from "../session/index.ts";

/**
 * Self-serve sign-up for the commercial cloud profile (DECISIONS.md, Self-serve sign-up): the
 * identity provider proves the address, by its emailed code or link, before anything is made here;
 * OfRecord then makes the Organization with the person as its first administrator, signed in on
 * that identity, as Linear and Slack make a workspace only after the code. No sign-in of OfRecord's
 * own: the identity port's claims are the only proof (docs/security.md, Self-serve sign-up).
 */

/**
 * Why a verified sign-in cannot make an Organization here: the provider did not vouch for the
 * address; it is a throwaway service's; or it is a .gov or .mil address, which an assisted install
 * sets up (owner, 21 October).
 */
export type SignUpRefusal = "unverified" | "throwaway" | "government";

/** The address a sign-up may make an Organization for, or why it may not. */
export function signUpAddress(
  claims: Pick<IdentityClaims, "email" | "emailVerified">,
): { email: string } | { refused: SignUpRefusal } {
  const email = claims.emailVerified === true ? claims.email?.trim() : undefined;
  if (!email || !emailDomain(email)) return { refused: "unverified" };
  if (isThrowawayAddress(email)) return { refused: "throwaway" };
  if (isGovernmentAddress(email)) return { refused: "government" };
  return { email };
}

export type SignUpOutcome =
  | { refused: SignUpRefusal }
  /** The form's every problem at once, each at its field. */
  | { issues: Issue[] }
  | { signedIn: SignedIn; organization: { slug: string; name: string } };

/** How many slugs past the name's own are tried before the name is refused as taken. */
const SLUG_TRIES = 20;

/**
 * Makes the Organization a verified sign-up names, with the person active as its administrator on
 * the identity they signed in with, and records it in the new Organization's audit log. The slug
 * is the name's, or the next free one ("ferncliff-trust-2"); two sign-ups racing for one take turns
 * by the unique slug.
 */
export async function signUp(
  db: Db,
  input: {
    claims: IdentityClaims;
    form: unknown;
    now: Date;
    ceilingSeen: ChecksCeiling;
    channel: string;
  },
): Promise<SignUpOutcome> {
  const address = signUpAddress(input.claims);
  if ("refused" in address) return address;
  const parsed = SignUpForm.safeParse(input.form, plainParse);
  if (!parsed.success)
    return {
      issues: parsed.error.issues.map((i) => ({
        path: i.path.map((p) => (typeof p === "number" ? p : String(p))),
        message: i.message,
        code: "invalid_value",
      })),
    };
  const { organization_name: name, display_name: displayName } = parsed.data;
  const base = organizationSlugFrom(name);
  for (let n = 1; n <= SLUG_TRIES; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    if (await findOrganization(db, slug)) continue;
    try {
      const created = await createOrganization(db, {
        name,
        slug,
        admin: {
          email: address.email,
          displayName,
          issuer: input.claims.issuer,
          subject: input.claims.subject,
        },
        now: input.now,
        ceilingSeen: input.ceilingSeen,
      });
      const scope = {
        organizationId: created.organizationId,
        actorId: created.admin.actorId,
        now: input.now,
      };
      await withSession(db, scope, (tx) =>
        audit(tx, scope, {
          kind: "organization.created",
          actorId: created.admin.actorId,
          channel: input.channel,
          detail: { how: "sign_up", email_domain: emailDomain(address.email) },
        }),
      );
      return {
        signedIn: signedInAs(created.organizationId, {
          id: created.admin.memberId,
          actor_id: created.admin.actorId,
          email: address.email,
          display_name: displayName,
        }),
        organization: { slug, name },
      };
    } catch (error) {
      // Another sign-up took the slug between the read and the write: the next one is tried.
      if (databaseCode(error) !== "23505") throw error;
    }
  }
  const message = "Organizations with names like this one already exist. Choose another name.";
  return { issues: [{ path: ["organization_name"], message, code: "invalid_value" }] };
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
