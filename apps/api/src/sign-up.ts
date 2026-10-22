import { emailDomain, isPublicMailbox } from "@ofrecord/engine";
import type { Clock, IdentityClaims, Ports } from "@ofrecord/ports";
import type { Issue } from "@ofrecord/schemas";
import { type Service, type SignUpRefusal, windowLimiter } from "@ofrecord/service";
import type { Context, Env, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { html } from "hono/html";
import { z } from "zod";
import {
  SIGN_UP_PATH,
  sealFor,
  secure,
  setSessionCookie,
  signInOf,
  startSignIn,
  unsealFor,
} from "./auth.ts";
import { WEB_CHANNEL } from "./caller.ts";
import { clientAddress } from "./client-address.ts";
import { describedBy, fieldProblem, lead, notice, page, textLink } from "./pages.ts";
import * as ui from "./styles/classes.gen.ts";

/**
 * Self-serve sign-up for the commercial cloud profile (wave 7, OWN-2; DECISIONS.md, Self-serve
 * sign-up; docs/security.md, Self-serve sign-up). `GET /auth/sign-up` sends the person to the
 * identity provider, whose one screen signs in and creates accounts alike and proves the address by
 * its emailed code or link, so nothing OfRecord shows depends on whether the address has an account
 * already. The verified claims come back sealed in a cookie of their own, and the same address then
 * shows the form: the organization's name and the person's, every problem answered at once beside
 * its field by the one schema (`SignUpForm`). The post makes the organization, signs the person in
 * as its administrator, and lands on Getting started. Server pages, as every page before a session
 * is: no script, the hashed style alone, posts only to the app.
 */
const SIGN_UP_COOKIE = "ofrecord_signup";
/** How long a verified sign-in may wait for the form, as long as a code's mail may take to read. */
const SIGN_UP_TTL_SECONDS = 30 * 60;

const HOUR = 60 * 60 * 1000;
/**
 * The limits on Organizations made (owner, 21 October): per client address, per email domain but
 * at a public mailbox service, where everyone shares one, and per identity.
 */
const limits = {
  address: { limit: 10, windowMs: HOUR },
  domain: { limit: 5, windowMs: 24 * HOUR },
  identity: { limit: 3, windowMs: 24 * HOUR },
};

/** A verified sign-in as the sign-up cookie holds it: the claims a sign-up and its session read. */
const Verified = z.object({
  issuer: z.string(),
  subject: z.string(),
  email: z.string().optional(),
  emailVerified: z.boolean().optional(),
  name: z.string().optional(),
  idToken: z.string().optional(),
  authMethods: z.array(z.string()).optional(),
  authContextClass: z.string().optional(),
  authTime: z.number().optional(),
  verifiedAt: z.number(),
});
type Verified = z.infer<typeof Verified>;

/** The claims the cookie holds, each optional one only where the provider gave it. */
const claimsOf = ({ verifiedAt: _at, authTime, ...rest }: Verified): IdentityClaims => {
  const given = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
  return {
    ...(given as unknown as Omit<IdentityClaims, "authTime">),
    ...(authTime === undefined ? {} : { authTime: new Date(authTime) }),
  };
};

/** What a verified sign-in leaves in the cookie: its claims but an Entra tenant's, which sign-up does not read. */
const heldOf = (
  { entra: _entra, authTime, ...rest }: IdentityClaims,
  verifiedAt: number,
): Verified => ({
  ...rest,
  ...(authTime ? { authTime: authTime.getTime() } : {}),
  verifiedAt,
});

/** What the form posted, as text, so a page with its problems keeps what was typed. */
const typedOf = (body: Record<string, unknown>): Typed => ({
  organization_name: typeof body.organization_name === "string" ? body.organization_name : "",
  display_name: typeof body.display_name === "string" ? body.display_name : "",
});

export interface SignUpDeps {
  service: Pick<Service, "signUp" | "sessions">;
  clock: Clock;
  ports: Ports;
  publicUrl: string;
  /** The profile's: whether sign-up is offered, the proxies in front, the assisted install's address. */
  signUp: { offered: boolean; proxyHops: number; assistedInstallEmail: string | null };
}

/** What the form holds as posted, so a page with its problems keeps what was typed. */
interface Typed {
  organization_name: string;
  display_name: string;
}

/**
 * Binds the sign-up pages, and answers the callback of a sign-in started for a sign-up: the
 * verified claims sealed for the form, never a session.
 */
export function bindSignUp(
  app: Hono<Env>,
  deps: SignUpDeps,
): (c: Context, claims: IdentityClaims) => Promise<Response> {
  const made = {
    address: windowLimiter(limits.address.limit, limits.address.windowMs),
    domain: windowLimiter(limits.domain.limit, limits.domain.windowMs),
    identity: windowLimiter(limits.identity.limit, limits.identity.windowMs),
  };
  /** The keys a sign-up is counted under: its address, its email's domain unless public, its identity. */
  const keysOf = (c: Context, claims: IdentityClaims) => {
    const email = claims.email ?? "";
    const domain = isPublicMailbox(email) ? null : emailDomain(email);
    return [
      [made.address, clientAddress(c, deps.signUp.proxyHops)],
      ...(domain ? [[made.domain, domain] as const] : []),
      [made.identity, `${claims.issuer} ${claims.subject}`],
    ] as const;
  };

  const verified = async (c: Context): Promise<Verified | null> => {
    const sealed = getCookie(c, SIGN_UP_COOKIE);
    const held = sealed ? await unsealFor(deps.ports, "sign-up", sealed, Verified) : null;
    const fresh =
      held && deps.clock.now().getTime() - held.verifiedAt <= SIGN_UP_TTL_SECONDS * 1000;
    return fresh ? held : null;
  };

  app.get(SIGN_UP_PATH, async (c) => {
    if (!deps.signUp.offered) return notOffered(c);
    // "Use another address" asks the provider again, whatever the cookie holds.
    const held = c.req.query("prompt") === "login" ? null : await verified(c);
    if (!held)
      return startSignIn(c, deps, {
        intent: "sign-up",
        organization: "",
        returnTo: "/",
        tryAgain: SIGN_UP_PATH,
      });
    const claims = claimsOf(held);
    const address = deps.service.signUp.address(claims);
    if ("refused" in address) return refusedPage(c, address.refused, claims, deps);
    return formPage(c, 200, {
      email: address.email,
      typed: { organization_name: "", display_name: claims.name ?? "" },
      issues: [],
      memberOf: await deps.service.signUp.organizationsOf(claims),
    });
  });

  app.post(SIGN_UP_PATH, async (c) => {
    if (!deps.signUp.offered) return notOffered(c);
    const held = await verified(c);
    if (!held)
      return notice(
        c,
        400,
        "Sign-up did not complete",
        "The sign-up took too long or started somewhere else.",
        html`<a href="${SIGN_UP_PATH}" class="${textLink}">Start again</a>`,
      );
    const claims = claimsOf(held);
    const keys = keysOf(c, claims);
    const now = deps.clock.now();
    if (keys.some(([limit, key]) => limit.slowed(key, now))) {
      c.set("accessNote", "sign_up.limited");
      return notice(
        c,
        429,
        "Too many organizations were made from here",
        "Try again tomorrow, or ask an administrator of an organization you work with to invite you.",
      );
    }
    const typed = typedOf(await c.req.parseBody());
    const outcome = await deps.service.signUp.create({ claims, form: typed, channel: WEB_CHANNEL });
    if ("refused" in outcome) return refusedPage(c, outcome.refused, claims, deps);
    if ("issues" in outcome)
      return formPage(c, 422, {
        email: claims.email ?? "",
        typed,
        issues: outcome.issues,
        memberOf: await deps.service.signUp.organizationsOf(claims),
      });
    for (const [limit, key] of keys) limit.count(key, now);
    const session = await deps.service.sessions.create({
      signedIn: outcome.signedIn,
      idToken: claims.idToken,
      signIn: signInOf(claims),
      channel: WEB_CHANNEL,
    });
    deleteCookie(c, SIGN_UP_COOKIE, { path: SIGN_UP_PATH });
    setSessionCookie(c, session.token, deps.publicUrl);
    // Getting started, which leads a new organization to its first project and invitations.
    return c.redirect("/", 303);
  });

  return async (c, claims) => {
    const held = heldOf(claims, deps.clock.now().getTime());
    setCookie(c, SIGN_UP_COOKIE, await sealFor(deps.ports, "sign-up", held), {
      httpOnly: true,
      sameSite: "Lax",
      secure: secure(deps.publicUrl),
      path: SIGN_UP_PATH,
      maxAge: SIGN_UP_TTL_SECONDS,
    });
    return c.redirect(SIGN_UP_PATH, 302);
  };
}

export const notOffered = (c: Context) =>
  notice(
    c,
    404,
    "Sign-up is not offered here",
    "Organizations here are set up by the people who run OfRecord. Ask an administrator of your organization to invite you.",
  );

/** Asks the provider again, for an address other than the one it signed in with. */
const anotherAddress = html`<a href="${SIGN_UP_PATH}?prompt=login" class="${textLink}">Use another address</a>`;

/** Why a verified sign-in makes no organization here, and the way on. */
export function refusedPage(
  c: Context,
  refused: SignUpRefusal,
  claims: IdentityClaims,
  deps: Pick<SignUpDeps, "signUp">,
) {
  const email = claims.email ?? "this address";
  if (refused === "government")
    return notice(
      c,
      403,
      "Government organizations are set up with you",
      `OfRecord sets up an organization for a .gov or .mil address as an assisted install, so its records are kept under your agency's rules.`,
      ...(deps.signUp.assistedInstallEmail
        ? [
            `Write to us from ${email} to arrange it.`,
            html`<a href="mailto:${deps.signUp.assistedInstallEmail}" class="${textLink}">${deps.signUp.assistedInstallEmail}</a>`,
          ]
        : ["Ask your OfRecord contact to arrange it."]),
    );
  if (refused === "throwaway")
    return notice(
      c,
      403,
      "Use your work email",
      `OfRecord does not make an organization for an address at a throwaway mail service, such as ${email}.`,
      anotherAddress,
    );
  return notice(
    c,
    403,
    "Confirm your email address first",
    `Your sign-in provider has not confirmed ${email}. Confirm it there, then start again.`,
    anotherAddress,
  );
}

/** One field of the form: its label, its problem between the label and the field, and the field. */
const field = (
  name: keyof Typed,
  label: string,
  autocomplete: string,
  typed: Typed,
  problem: string | undefined,
) => {
  const error = `${name}-error`;
  return html`<div class="flex flex-col gap-2"><label for="${name}" class="${ui.label}">${label}</label>
${fieldProblem(error, problem)}<input id="${name}" type="text" name="${name}" value="${typed[name]}" autocomplete="${autocomplete}"${describedBy(error, problem)} data-size="touch" class="${ui.input}"></div>`;
};

/**
 * The form: whose address it is, with the way to use another; the organization's name and the
 * person's; and the organizations the identity is already in, each a sign-in, as Linear offers
 * "Join existing workspace instead".
 */
export function formPage(
  c: Context,
  status: 200 | 422,
  view: {
    email: string;
    typed: Typed;
    issues: Issue[];
    memberOf: { slug: string; name: string }[];
  },
) {
  const problem = (name: keyof Typed) =>
    view.issues.find((i) => i.path[0] === name)?.message ?? undefined;
  const title = "Create your organization";
  return page(
    c,
    status,
    title,
    lead(
      title,
      html`<p class="text-pretty">Signed in as ${view.email}. You will be its administrator.</p>
${anotherAddress}
<form method="post" action="${SIGN_UP_PATH}" novalidate class="flex flex-col gap-4">
${field("organization_name", "Organization name", "organization", view.typed, problem("organization_name"))}
${field("display_name", "Your name", "name", view.typed, problem("display_name"))}
<button type="submit" class="${ui.button}">Create organization</button>
</form>
${
  view.memberOf.length
    ? html`<div class="flex flex-col gap-1 text-sm"><p class="text-pretty text-muted-foreground">Or open one you are in.</p>
<ul class="flex flex-wrap gap-x-4">${view.memberOf.map(
        (o) =>
          html`<li><a href="/auth/sign-in?organization=${encodeURIComponent(o.slug)}" class="${textLink}">${o.name}</a></li>`,
      )}</ul></div>`
    : ""
}`,
    ),
  );
}
