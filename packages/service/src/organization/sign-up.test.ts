import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows, withSession } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { signUpAddress } from "./sign-up.ts";

/**
 * Self-serve sign-up (wave 7, OWN-2; DECISIONS.md, Self-serve sign-up): an Organization only for an
 * address the identity provider vouches for, never a throwaway or a government one, with the
 * person active as its administrator on the identity they signed in with.
 */
describe("who may sign up", () => {
  const claims = (email: string | undefined, emailVerified?: boolean) => ({
    ...(email === undefined ? {} : { email }),
    ...(emailVerified === undefined ? {} : { emailVerified }),
  });

  it("takes an address the provider vouched for", () => {
    expect(signUpAddress(claims(" ana@ferncliff.org ", true))).toEqual({
      email: "ana@ferncliff.org",
    });
  });

  it("refuses an address not vouched for, a throwaway one, and a government one", () => {
    expect(signUpAddress(claims("ana@ferncliff.org", false))).toEqual({ refused: "unverified" });
    expect(signUpAddress(claims("ana@ferncliff.org"))).toEqual({ refused: "unverified" });
    expect(signUpAddress(claims(undefined, true))).toEqual({ refused: "unverified" });
    expect(signUpAddress(claims("ana", true))).toEqual({ refused: "unverified" });
    expect(signUpAddress(claims("ana@mailinator.com", true))).toEqual({ refused: "throwaway" });
    expect(signUpAddress(claims("ana@county.gov", true))).toEqual({ refused: "government" });
    expect(signUpAddress(claims("ops@army.mil", true))).toEqual({ refused: "government" });
  });
});

describe.skipIf(!hasDatabase())("self-serve sign-up", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  const identity = () => {
    const subject = uuidv7();
    return {
      issuer: "https://idp.test",
      subject,
      email: `ana-${subject}@ferncliff.org`,
      emailVerified: true,
    };
  };
  const signUp = (claims: ReturnType<typeof identity>, form: Record<string, unknown>) =>
    h.service.signUp.create({ claims, form, channel: "web" });

  it("makes the organization with the person its active administrator, and records it", async () => {
    const claims = identity();
    const name = `Ferncliff ${claims.subject.slice(-8)}`;
    const made = await signUp(claims, { organization_name: name, display_name: "Ana Ruiz" });
    if (!("signedIn" in made)) throw new Error(`not made: ${JSON.stringify(made)}`);
    expect(made.organization).toEqual({
      slug: `ferncliff-${claims.subject.slice(-8)}`,
      name,
    });
    expect(made.signedIn.actor.displayName).toBe("Ana Ruiz");
    expect(made.signedIn.member.email).toBe(claims.email);
    // A sign-in on the same identity finds the member, active, with nothing to accept.
    const again = await h.service.signIn({ organizationSlug: made.organization.slug, claims });
    expect(again.member.id).toBe(made.signedIn.member.id);
    const read = <T>(query: ReturnType<typeof sql>) =>
      withSession(h.db, made.signedIn.session, (tx) => rows<T>(tx, query));
    const [grant] = await read<{ name: string; project_id: string | null; status: string }>(
      sql`SELECT r.name, g.project_id, m.status FROM role_grants g JOIN roles r ON r.id = g.role_id
           JOIN members m ON m.id = g.member_id WHERE g.member_id = ${made.signedIn.member.id}`,
    );
    expect(grant).toEqual({ name: "Admin", project_id: null, status: "active" });
    const audited = await read<{
      kind: string;
      actor_id: string;
      channel: string;
      detail: unknown;
    }>(
      sql`SELECT kind, actor_id, channel, detail FROM audit_events WHERE kind = 'organization.created'`,
    );
    expect(audited).toEqual([
      {
        kind: "organization.created",
        actor_id: made.signedIn.actor.id,
        channel: "web",
        detail: { how: "sign_up", email_domain: "ferncliff.org" },
      },
    ]);
    // It is listed among the organizations of that identity, and of no other.
    expect(await h.service.signUp.organizationsOf(claims)).toEqual([made.organization]);
    expect(await h.service.signUp.organizationsOf(identity())).toEqual([]);
  });

  it("takes the next free slug when the name's own is taken", async () => {
    const suffix = uuidv7().slice(-8);
    const form = { organization_name: `Kettle ${suffix}`, display_name: "Ana Ruiz" };
    const first = await signUp(identity(), form);
    const second = await signUp(identity(), form);
    expect("signedIn" in first && first.organization.slug).toBe(`kettle-${suffix}`);
    expect("signedIn" in second && second.organization.slug).toBe(`kettle-${suffix}-2`);
  });

  it("answers every problem of the form at once, and makes nothing", async () => {
    const claims = identity();
    expect(await signUp(claims, { organization_name: "", display_name: " " })).toEqual({
      issues: [
        {
          path: ["organization_name"],
          message: "Enter a name for the organization.",
          code: "invalid_value",
        },
        { path: ["display_name"], message: "Enter a name for yourself.", code: "invalid_value" },
      ],
    });
    expect(await h.service.signUp.organizationsOf(claims)).toEqual([]);
  });

  it("makes nothing for an address it refuses", async () => {
    const claims = { ...identity(), email: "ops@county.gov" };
    expect(await signUp(claims, { organization_name: "County", display_name: "Ops" })).toEqual({
      refused: "government",
    });
    expect(
      await signUp(
        { ...identity(), emailVerified: false },
        {
          organization_name: "Unverified",
          display_name: "Ana",
        },
      ),
    ).toEqual({ refused: "unverified" });
    expect(await h.service.signUp.organizationsOf(claims)).toEqual([]);
  });
});
