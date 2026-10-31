import { uuidv7 } from "@ofrecord/db/ids";
import { SignUpForm } from "@ofrecord/schemas/sign-up";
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
    await h?.close();
  });

  /** A person at a domain of their own, so no test's domain count reaches another's. */
  const identity = (domain = `d${uuidv7().slice(-10)}.example`) => {
    const subject = uuidv7();
    return {
      issuer: "https://idp.test",
      subject,
      email: `ana-${subject}@${domain}`,
      emailVerified: true,
    };
  };
  const signUp = (
    claims: ReturnType<typeof identity>,
    form: Record<string, unknown>,
    signUpId = uuidv7(),
  ) => h.service.signUp.create({ claims, form, signUpId, channel: "web" });
  const named = (n: string) => ({
    organization_name: `${n} ${uuidv7().slice(-8)}`,
    display_name: "Ana",
    time_zone: "America/New_York",
  });
  const madeOf = (outcome: Awaited<ReturnType<typeof signUp>>) => {
    if (!("signedIn" in outcome)) throw new Error(`not made: ${JSON.stringify(outcome)}`);
    return outcome;
  };

  it("makes the organization with the person its only administrator, and records it in the same transaction", async () => {
    const claims = identity("ferncliff.example");
    const name = `Ferncliff ${claims.subject.slice(-8)}`;
    const signUpId = uuidv7();
    const made = madeOf(
      await signUp(
        claims,
        { organization_name: name, display_name: "Ana Ruiz", time_zone: "America/New_York" },
        signUpId,
      ),
    );
    expect(made.organization).toEqual({ slug: `ferncliff-${claims.subject.slice(-8)}`, name });
    expect(made.again).toBe(false);
    expect(made.signedIn.actor.displayName).toBe("Ana Ruiz");
    expect(made.signedIn.member.email).toBe(claims.email);
    // A sign-in on the same identity finds the member, active, with nothing to accept.
    const again = await h.service.signIn({ organizationSlug: made.organization.slug, claims });
    expect(again.member.id).toBe(made.signedIn.member.id);
    const read = <T>(query: ReturnType<typeof sql>) =>
      withSession(h.db, made.signedIn.session, (tx) => rows<T>(tx, query));
    // Exactly one grant in the new organization: Admin, across it.
    expect(
      await read(
        sql`SELECT r.name, g.project_id, m.status FROM role_grants g JOIN roles r ON r.id = g.role_id
             JOIN members m ON m.id = g.member_id WHERE g.revoked_at IS NULL`,
      ),
    ).toEqual([{ name: "Admin", project_id: null, status: "active" }]);
    expect(
      await read(
        sql`SELECT kind, actor_id, channel, detail FROM audit_events WHERE kind = 'organization.created'`,
      ),
    ).toEqual([
      {
        kind: "organization.created",
        actor_id: made.signedIn.actor.id,
        channel: "web",
        detail: { how: "sign_up", email_domain: "ferncliff.example", sign_up_id: signUpId },
      },
    ]);
    // Its administrator reads nothing of another organization.
    expect(
      await read(
        sql`SELECT id FROM members WHERE organization_id = ${h.organization.organizationId}`,
      ),
    ).toEqual([]);
    expect(await read(sql`SELECT id FROM projects`)).toEqual([]);
    // It is listed among the organizations of that identity, and of no other.
    expect(await h.service.signUp.organizationsOf(claims)).toEqual([made.organization]);
    expect(await h.service.signUp.organizationsOf(identity())).toEqual([]);
  });

  it("spends a sealed sign-up once: posts of it at once make one organization and sign in to it", async () => {
    const claims = identity();
    const signUpId = uuidv7();
    const form = named("Twice");
    const outcomes = await Promise.all(
      Array.from({ length: 6 }, () => signUp(claims, form, signUpId)),
    );
    const made = outcomes.map(madeOf);
    expect(new Set(made.map((m) => m.organization.slug)).size).toBe(1);
    expect(made.filter((m) => !m.again)).toHaveLength(1);
    expect(new Set(made.map((m) => m.signedIn.member.id)).size).toBe(1);
    expect(await h.service.signUp.organizationsOf(claims)).toHaveLength(1);
  });

  it("holds an identity to 3 organizations a day, however many it asks for at once", async () => {
    const claims = identity();
    const outcomes = await Promise.all(
      Array.from({ length: 8 }, () => signUp(claims, named("Race"))),
    );
    expect(outcomes.filter((o) => "signedIn" in o)).toHaveLength(3);
    expect(outcomes.filter((o) => "limited" in o)).toEqual(
      Array.from({ length: 5 }, () => ({ limited: "identity" })),
    );
    expect(await h.service.signUp.organizationsOf(claims)).toHaveLength(3);
  });

  it("counts a mailbox's +tags as one mailbox, and a domain's people together", async () => {
    // One mailbox, a new identity each time: the fourth is held to the mailbox's 3.
    const domain = `m${uuidv7().slice(-10)}.example`;
    for (const tag of ["a", "b", "c"])
      madeOf(await signUp({ ...identity(domain), email: `ana+${tag}@${domain}` }, named("Tag")));
    expect(await signUp({ ...identity(domain), email: `Ana+d@${domain}` }, named("Tag"))).toEqual({
      limited: "mailbox",
    });
    // Another mailbox of the domain makes the fourth and fifth; the sixth is held to the domain's 5.
    madeOf(await signUp({ ...identity(domain), email: `ben@${domain}` }, named("Dom")));
    madeOf(await signUp({ ...identity(domain), email: `cy@${domain}` }, named("Dom")));
    expect(await signUp({ ...identity(domain), email: `di@${domain}` }, named("Dom"))).toEqual({
      limited: "domain",
    });
  });

  it("takes the next free slug when the name's own is taken, and never a reserved one", async () => {
    const suffix = uuidv7().slice(-8);
    const form = {
      organization_name: `Kettle ${suffix}`,
      display_name: "Ana Ruiz",
      time_zone: "America/New_York",
    };
    const first = madeOf(await signUp(identity(), form));
    const second = madeOf(await signUp(identity(), form));
    expect(first.organization.slug).toBe(`kettle-${suffix}`);
    expect(second.organization.slug).toBe(`kettle-${suffix}-2`);
    const reserved = madeOf(
      await signUp(identity(), {
        organization_name: "OfRecord",
        display_name: "Ana",
        time_zone: "America/New_York",
      }),
    );
    expect(reserved.organization.slug).not.toBe("ofrecord");
  });

  it("takes a typed address once, and offers the next free one when it is taken", async () => {
    const slug = `typed-${uuidv7().slice(-8)}`;
    const made = madeOf(
      await signUp(identity(), { ...named("Typed"), organization_slug: ` ${slug.toUpperCase()} ` }),
    );
    expect(made.organization.slug).toBe(slug);
    expect(await signUp(identity(), { ...named("Typed"), organization_slug: slug })).toEqual({
      issues: [
        {
          path: ["organization_slug"],
          message: `That address is taken. ${slug}-2 is free.`,
          code: "invalid_value",
        },
      ],
      suggestedSlug: `${slug}-2`,
    });
  });

  it("answers every problem of the form at once, and makes nothing", async () => {
    const claims = identity();
    const form = {
      organization_name: "",
      organization_slug: "1x",
      display_name: " ",
      time_zone: "America/New_York",
    };
    // Each beside its field, in the shared form's own words, which its test pins.
    const owner = (SignUpForm.safeParse(form).error?.issues ?? []).map((i) => i.message);
    expect(await signUp(claims, form)).toEqual({
      issues: [
        { path: ["organization_name"], message: owner[0], code: "invalid_value" },
        { path: ["organization_slug"], message: owner[1], code: "invalid_value" },
        { path: ["display_name"], message: owner[2], code: "invalid_value" },
      ],
    });
    expect(owner).toHaveLength(3);
    expect(await h.service.signUp.organizationsOf(claims)).toEqual([]);
  });

  it("makes nothing for an address it refuses, a deployment's own throwaway domain among them", async () => {
    const claims = { ...identity(), email: "ops@county.gov." };
    expect(await signUp(claims, named("County"))).toEqual({ refused: "government" });
    expect(await signUp({ ...identity(), emailVerified: false }, named("Unverified"))).toEqual({
      refused: "unverified",
    });
    expect(
      await h.service.signUp.create({
        claims: identity("burner.example"),
        form: named("Burner"),
        signUpId: uuidv7(),
        channel: "web",
        blocked: ["burner.example"],
      }),
    ).toEqual({ refused: "throwaway" });
    expect(await h.service.signUp.organizationsOf(claims)).toEqual([]);
  });
});
