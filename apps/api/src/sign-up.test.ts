import { uuidv7 } from "@ofrecord/db/ids";
import type { IdentityClaims } from "@ofrecord/ports";
import { SIGN_UP_PER_DAY } from "@ofrecord/service";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.ts";
import { SIGN_IN_COOKIE } from "./auth.ts";
import { pagePolicy } from "./pages.ts";
import { limitKey } from "./sign-up.ts";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

/** The value a response sets for `name`, or undefined. */
const cookieOf = (response: Response, name: string) =>
  response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0] as string)
    .find((c) => c.startsWith(`${name}=`) && c.length > name.length + 1);

/**
 * Self-serve sign-up through the API (wave 7, OWN-2; docs/security.md, Self-serve sign-up): the
 * provider's sign-in first, its verified claims sealed for the form, then the form, which makes
 * the organization and signs its administrator in. The provider is the profile's identity port,
 * its two calls stood in for, as auth-flow.test.ts does.
 */
describe.skipIf(!hasDatabase())("self-serve sign-up", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await testApp();
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await t?.close();
  });

  const origin = () => new URL(t.profile.publicUrl).origin;
  /** A person at a domain of their own, so no test's domain count reaches another's. */
  const person = (more: Partial<IdentityClaims> = {}): IdentityClaims => {
    const subject = uuidv7();
    return {
      issuer: "https://idp.test",
      subject,
      email: `ana-${subject.slice(-12)}@d${subject.slice(-10)}.example`,
      emailVerified: true,
      name: "Ana Ruiz",
      idToken: "id-token",
      ...more,
    };
  };

  /** Starts a sign-up and comes back from the provider as `claims`: the sign-up cookie. */
  async function verified(claims: IdentityClaims): Promise<string> {
    const { identity } = t.profile.ports;
    vi.spyOn(identity, "beginSignIn").mockResolvedValueOnce({
      url: "http://idp.test/authorize",
      state: "s",
      nonce: "n",
      codeVerifier: "v",
    });
    const start = await t.app.request("/auth/sign-up");
    expect(start.status).toBe(302);
    expect(start.headers.get("location")).toBe("http://idp.test/authorize");
    const pending = cookieOf(start, SIGN_IN_COOKIE) as string;
    vi.spyOn(identity, "completeSignIn").mockResolvedValueOnce(claims);
    const back = await t.app.request("/auth/callback?code=c&state=s", {
      headers: { cookie: pending },
    });
    // The verified address goes on to the form, with no session and nothing made yet.
    expect(back.status).toBe(302);
    expect(back.headers.get("location")).toBe("/auth/sign-up");
    expect(cookieOf(back, "ofrecord_session")).toBeUndefined();
    // On path `/`, as `__Host-` asks on an HTTPS deployment, so no sibling can plant one.
    expect(back.headers.getSetCookie().find((c) => c.startsWith("ofrecord_signup="))).toContain(
      "; Path=/;",
    );
    return cookieOf(back, "ofrecord_signup") as string;
  }

  const post = (
    cookie: string,
    fields: [string, string][],
    from = origin(),
    { app = t.app, forwarded }: { app?: typeof t.app; forwarded?: string } = {},
  ) =>
    app.request("/auth/sign-up", {
      method: "POST",
      headers: {
        origin: from,
        cookie,
        "content-type": "application/x-www-form-urlencoded",
        ...(forwarded ? { "x-forwarded-for": forwarded } : {}),
      },
      body: new URLSearchParams(fields).toString(),
    });
  const form = (name: string): [string, string][] => [
    ["organization_name", `${name} ${uuidv7().slice(-8)}`],
    ["display_name", "Ana"],
    ["time_zone", "America/Chicago"],
  ];

  it("asks the provider, shows the form, answers every problem at once, then makes the organization and signs in", async () => {
    const claims = person();
    const cookie = await verified(claims);
    const form = await t.app.request("/auth/sign-up", { headers: { cookie } });
    expect(form.status).toBe(200);
    expect(form.headers.get("content-security-policy")).toBe(pagePolicy);
    expect(form.headers.get("cache-control")).toBe("no-store");
    const page = await form.text();
    expect(page).toContain("Create your organization");
    expect(page).toContain(`Signed in as ${claims.email}.`);
    expect(page).toContain('value="Ana Ruiz"');
    expect(page).not.toContain("<script");

    const refused = await post(cookie, [
      ["organization_name", " "],
      ["display_name", ""],
    ]);
    expect(refused.status).toBe(422);
    const problems = await refused.text();
    expect(problems).toContain("Enter a name for the organization.");
    expect(problems).toContain("Enter a name for yourself.");
    expect(problems).toContain("Choose the time zone deadlines count in.");
    expect(problems).toContain('aria-invalid="true"');

    const name = `Ferncliff ${claims.subject.slice(-8)}`;
    const made = await post(cookie, [
      ["organization_name", name],
      ["display_name", "Ana Ruiz"],
      ["time_zone", "America/Chicago"],
    ]);
    expect(made.status).toBe(303);
    expect(made.headers.get("location")).toBe("/");
    expect(made.headers.getSetCookie().join("\n")).toMatch(
      /ofrecord_signup=; Max-Age=0; Path=\/$/im,
    );
    const session = cookieOf(made, "ofrecord_session") as string;
    const me = await t.app.request("/api/v1/whoami", { headers: { cookie: session } });
    expect(me.status).toBe(200);
    const whoami = (await me.json()) as {
      organization: { name: string; slug: string };
      actor: { display_name: string };
    };
    expect(whoami.organization).toMatchObject({
      name,
      slug: `ferncliff-${claims.subject.slice(-8)}`,
    });
    expect(whoami.actor.display_name).toBe("Ana Ruiz");
    // Made with its working calendar: the zone chosen, Monday to Friday, US federal holidays.
    const settings = await t.app.request("/api/v1/organization/settings", {
      headers: { cookie: session },
    });
    expect(((await settings.json()) as { calendar: unknown }).calendar).toEqual({
      time_zone: "America/Chicago",
      working_days: [1, 2, 3, 4, 5],
      holidays: "us_federal",
      closed_days: [],
    });

    // Signed up, the form lists the organization the identity is now in.
    const again = await t.app.request("/auth/sign-up", { headers: { cookie } });
    expect(await again.text()).toContain(`?organization=${whoami.organization.slug}`);
  });

  it("lets a verified address join an organization its domain lets in, with the join role, once its administrator adds the domain (owner, 22 October)", async () => {
    // An administrator signs up, then adds their own address's domain with a role.
    const admin = person();
    const domain = admin.email?.split("@")[1] as string;
    const made = await post(await verified(admin), form("Joinable"));
    const adminSession = cookieOf(made, "ofrecord_session") as string;
    const api = (path: string, init: RequestInit = {}) =>
      t.app.request(`/api/v1${path}`, {
        ...init,
        headers: {
          cookie: adminSession,
          origin: origin(),
          "content-type": "application/json",
          ...(init.headers ?? {}),
        },
      });
    const me = (await (await api("/whoami")).json()) as { organization: { slug: string } };
    const roles = (await (await api("/roles")).json()) as {
      items: { id: string; permissions: string[] }[];
    };
    // A role that manages nothing, as joiners may only be granted.
    const requester = roles.items.find(
      (r) => !r.permissions.some((p) => p.startsWith("org.") || p.endsWith(".manage")),
    )?.id as string;
    const offered = (await (await api("/organization/join-domains")).json()) as {
      own_domain: string;
    };
    expect(offered.own_domain).toBe(domain);
    const add = (body: Record<string, unknown>) =>
      api("/organization/join-domains", { method: "POST", body: JSON.stringify(body) });
    // A public mail service's domain is refused; another domain waits for its TXT record.
    expect((await add({ domain: "gmail.com", role_id: requester })).status).toBe(422);
    const waiting = (await (
      await add({ domain: "elsewhere.example", role_id: requester })
    ).json()) as {
      domains: { domain: string; verified_by: string | null }[];
    };
    expect(waiting.domains).toEqual([
      expect.objectContaining({ domain: "elsewhere.example", verified_by: null }),
    ]);
    const on = await add({ domain });
    expect(on.status).toBe(200);

    // A colleague at the domain is offered the organization and joins it, signed in.
    const colleague = person({ email: `lee@${domain}` });
    const cookie = await verified(colleague);
    const shown = await (await t.app.request("/auth/sign-up", { headers: { cookie } })).text();
    expect(shown).toContain("Your address lets you join:");
    expect(shown).toContain(`value="${me.organization.slug}"`);
    const joined = await t.app.request("/auth/sign-up/join", {
      method: "POST",
      headers: {
        origin: origin(),
        cookie,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ organization: me.organization.slug }).toString(),
    });
    expect(joined.status).toBe(303);
    const session = cookieOf(joined, "ofrecord_session") as string;
    const who = (await (
      await t.app.request("/api/v1/whoami", { headers: { cookie: session } })
    ).json()) as { organization: { slug: string }; permissions: { organization: string[] } };
    expect(who.organization.slug).toBe(me.organization.slug);
    expect(who.permissions.organization).not.toContain("org.manage");

    // Someone at another domain is not offered it, and a post to join it is refused.
    const stranger = person();
    const strangerCookie = await verified(stranger);
    const notShown = await (
      await t.app.request("/auth/sign-up", { headers: { cookie: strangerCookie } })
    ).text();
    expect(notShown).not.toContain("Your address lets you join:");
    const refused = await t.app.request("/auth/sign-up/join", {
      method: "POST",
      headers: {
        origin: origin(),
        cookie: strangerCookie,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ organization: me.organization.slug }).toString(),
    });
    expect(refused.status).toBe(403);
  });

  it("refuses a government, a throwaway, or an unverified address, making nothing", async () => {
    for (const [claims, title] of [
      [person({ email: "ops@county.gov" }), "Government organizations are set up with you"],
      [person({ email: "x@mailinator.com" }), "Use your work email"],
      [person({ emailVerified: false }), "Confirm your email address first"],
    ] as const) {
      const cookie = await verified(claims);
      const shown = await t.app.request("/auth/sign-up", { headers: { cookie } });
      expect(shown.status).toBe(403);
      expect(await shown.text()).toContain(title);
      const posted = await post(cookie, [
        ["organization_name", "Anything"],
        ["display_name", "Ops"],
      ]);
      expect(posted.status).toBe(403);
      expect(await t.harness.service.signUp.organizationsOf(claims)).toEqual([]);
    }
  });

  it("spends a sign-up once: posts of it at once make one organization, and each signs in to it", async () => {
    const claims = person();
    const cookie = await verified(claims);
    const fields = form("Twice");
    const posts = await Promise.all(Array.from({ length: 6 }, () => post(cookie, fields)));
    expect(posts.map((p) => p.status)).toEqual(Array(6).fill(303));
    expect(await t.harness.service.signUp.organizationsOf(claims)).toHaveLength(1);
  });

  /** The app at the owner's limits, which the dev profile raises for developers. */
  const owners = () =>
    createApp({
      profile: { ...t.profile, signUp: { ...t.profile.signUp, perDay: SIGN_UP_PER_DAY } },
      db: t.harness.db,
    });

  it("limits the organizations one identity makes to 3 a day, and says so", async () => {
    const limited = owners();
    try {
      const claims = person();
      const at = { app: limited.app };
      for (const _ of [1, 2, 3])
        expect((await post(await verified(claims), form("Limit"), origin(), at)).status).toBe(303);
      const refused = await post(await verified(claims), form("Limit"), origin(), at);
      expect(refused.status).toBe(429);
      expect(await refused.text()).toContain("Too many organizations were made from here");
    } finally {
      await limited.close();
    }
  });

  it("limits one mailbox, its +tags one, and one email domain", async () => {
    const limited = owners();
    try {
      const at = { app: limited.app };
      const domain = `m${uuidv7().slice(-10)}.example`;
      const as = (local: string) => person({ email: `${local}@${domain}` });
      for (const local of ["ana+a", "ana+b", "ana+c"])
        expect((await post(await verified(as(local)), form("Tag"), origin(), at)).status).toBe(303);
      expect((await post(await verified(as("Ana+d")), form("Tag"), origin(), at)).status).toBe(429);
      for (const local of ["ben", "cy"])
        expect((await post(await verified(as(local)), form("Dom"), origin(), at)).status).toBe(303);
      expect((await post(await verified(as("di")), form("Dom"), origin(), at)).status).toBe(429);
    } finally {
      await limited.close();
    }
  });

  it("limits one client address, read from the proxy's entry, to 10 an hour", async () => {
    const hopped = createApp({
      profile: { ...t.profile, signUp: { ...t.profile.signUp, proxyHops: 1 } },
      db: t.harness.db,
    });
    try {
      const from = (client: string) => ({ app: hopped.app, forwarded: `6.6.6.6, ${client}` });
      for (let n = 0; n < 10; n++)
        expect(
          (await post(await verified(person()), form("Addr"), origin(), from("203.0.113.9")))
            .status,
        ).toBe(303);
      expect(
        (await post(await verified(person()), form("Addr"), origin(), from("203.0.113.9"))).status,
      ).toBe(429);
      // Another client, and the same one's forged left part, are not that one.
      expect(
        (await post(await verified(person()), form("Addr"), origin(), from("203.0.113.10"))).status,
      ).toBe(303);
    } finally {
      await hopped.close();
    }
  });

  it("refuses a post from another origin, and one without a sign-up in progress", async () => {
    const cookie = await verified(person());
    const forged = await post(cookie, [["organization_name", "Forged"]], "https://evil.example");
    expect(forged.status).toBe(403);
    const none = await post("", [["organization_name", "Nobody"]]);
    expect(none.status).toBe(400);
    expect(await none.text()).toContain("Sign-up did not complete");
    const stale = await post("ofrecord_signup=not-sealed", [["organization_name", "Stale"]]);
    expect(stale.status).toBe(400);
  });

  it("is not offered where the profile does not offer it", async () => {
    const closed = createApp({
      profile: { ...t.profile, signUp: { ...t.profile.signUp, offered: false } },
      db: t.harness.db,
    });
    const page = await closed.app.request("/auth/sign-up");
    expect(page.status).toBe(404);
    expect(await page.text()).toContain("Sign-up is not offered here");
    await closed.close();
  });
});

describe("the key a client address is limited under", () => {
  it("is an IPv4 address whole and an IPv6 address by its /64", () => {
    expect(limitKey("203.0.113.9")).toBe("203.0.113.9");
    expect(limitKey("2001:db8:abcd:12:1::5")).toBe("2001:db8:abcd:12::/64");
    expect(limitKey("2001:DB8:abcd:0012:ffff:1:2:3")).toBe("2001:db8:abcd:12::/64");
    expect(limitKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(limitKey("unknown")).toBe("unknown");
  });
});
