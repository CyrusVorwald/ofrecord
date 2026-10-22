import { uuidv7 } from "@ofrecord/db/ids";
import type { Clock, IdentityClaims, Ports } from "@ofrecord/ports";
import type { Issue } from "@ofrecord/schemas";
import {
  type Service,
  type SignUpOutcome,
  type SignUpRefusal,
  windowLimiter,
} from "@ofrecord/service";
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

/**
 * Organizations made from one client address in an hour, counted in the process before the one
 * transaction that counts the identity's, mailbox's, and domain's own rows (owner, 21 October;
 * `SIGN_UP_LIMITS` in the service): a first layer, which a process restart or a second instance
 * resets, so it is never the only one.
 */
const ADDRESS_LIMIT = { most: 10, windowMs: 60 * 60 * 1000 };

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
  /** This sign-up's own id, spent by the organization it makes, so a second post makes none. */
  signUpId: z.uuid(),
});
type Verified = z.infer<typeof Verified>;

/** The claims the cookie holds, each optional one only where the provider gave it. */
const claimsOf = ({
  verifiedAt: _at,
  signUpId: _id,
  authTime,
  ...rest
}: Verified): IdentityClaims => {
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
  signUpId: uuidv7(),
});

/** What the form posted, as text, so a page with its problems keeps what was typed. */
const typedOf = (body: Record<string, unknown>): Typed => {
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  return {
    organization_name: text(body.organization_name),
    organization_slug: text(body.organization_slug),
    display_name: text(body.display_name),
  };
};

export interface SignUpDeps {
  service: Pick<Service, "signUp" | "sessions">;
  clock: Clock;
  ports: Ports;
  publicUrl: string;
  /**
   * The profile's: whether sign-up is offered, how many entries the trusted proxies append to
   * `X-Forwarded-For`, the assisted install's address, and the deployment's own throwaway domains.
   */
  signUp: {
    offered: boolean;
    proxyHops: number | undefined;
    assistedInstallEmail: string | null;
    blockedDomains: readonly string[];
    perDay: { identity: number; mailbox: number; domain: number };
  };
}

/** What the form holds as posted, so a page with its problems keeps what was typed. */
interface Typed {
  organization_name: string;
  organization_slug: string;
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
  const fromAddress = windowLimiter(ADDRESS_LIMIT.most, ADDRESS_LIMIT.windowMs);
  const addressOf = (c: Context) => limitKey(clientAddress(c, deps.signUp.proxyHops ?? 0));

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
    const address = deps.service.signUp.address(claims, deps.signUp.blockedDomains);
    if ("refused" in address) return refusedPage(c, address.refused, claims, deps);
    return formPage(c, 200, {
      email: address.email,
      typed: { organization_name: "", organization_slug: "", display_name: claims.name ?? "" },
      issues: [],
      memberOf: await deps.service.signUp.organizationsOf(claims),
    });
  });

  /** A post that made nothing: refused, limited, or with problems at its fields. */
  const notMade = async (
    c: Context,
    outcome: Exclude<SignUpOutcome, { signedIn: unknown }>,
    claims: IdentityClaims,
    typed: Typed,
  ) => {
    if ("refused" in outcome) return refusedPage(c, outcome.refused, claims, deps);
    if ("limited" in outcome) return limitedPage(c);
    return formPage(c, 422, {
      email: claims.email ?? "",
      typed: outcome.suggestedSlug ? { ...typed, organization_slug: outcome.suggestedSlug } : typed,
      issues: outcome.issues,
      memberOf: await deps.service.signUp.organizationsOf(claims),
    });
  };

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
    const address = addressOf(c);
    const now = deps.clock.now();
    if (fromAddress.slowed(address, now)) return limitedPage(c);
    const typed = typedOf(await c.req.parseBody());
    const outcome = await deps.service.signUp.create({
      claims,
      form: typed,
      signUpId: held.signUpId,
      channel: WEB_CHANNEL,
      blocked: deps.signUp.blockedDomains,
      perDay: deps.signUp.perDay,
    });
    if (!("signedIn" in outcome)) return notMade(c, outcome, claims, typed);
    // A second post of the same sign-up signs in to what the first made, and counts nothing.
    if (!outcome.again) fromAddress.count(address, now);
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

/** Too many organizations from here, by address, identity, mailbox, or domain: said alike for each. */
const limitedPage = (c: Context) => {
  c.set("accessNote", "sign_up.limited");
  return notice(
    c,
    429,
    "Too many organizations were made from here",
    "Try again tomorrow, or ask an administrator of an organization you work with to invite you.",
  );
};

/**
 * The key a client address is limited under: an IPv4 address whole, an IPv6 address by its /64,
 * since one host holds a whole /64 and would otherwise rotate past the limit for free.
 */
export function limitKey(address: string): string {
  if (!address.includes(":")) return address;
  const [head = "", tail = ""] = address.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = address.includes("::")
    ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right]
    : left;
  return `${groups
    .slice(0, 4)
    .map((g) => g.toLowerCase().replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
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

/** One field of the form: its label, its help, its problem between them and the field, and the field. */
const field = (
  name: keyof Typed,
  label: string,
  autocomplete: string,
  view: { typed: Typed; problem: string | undefined; first: boolean; help?: string },
) => {
  const error = `${name}-error`;
  const help = view.help ? `${name}-help` : "";
  return html`<div class="flex flex-col gap-2"><label for="${name}" class="${ui.label}">${label}</label>
${view.help ? html`<p id="${help}" class="text-sm text-pretty text-muted-foreground">${view.help}</p>` : ""}${fieldProblem(error, view.problem)}<input id="${name}" type="text" name="${name}" value="${view.typed[name]}" autocomplete="${autocomplete}"${describedBy(error, view.problem, help)}${view.first ? html` autofocus` : ""} data-size="touch" class="${ui.input}"></div>`;
};

/** The form's fields, in order: the summary and the first problem's focus follow it. */
const fields: { name: keyof Typed; label: string; autocomplete: string; help?: string }[] = [
  { name: "organization_name", label: "Organization name", autocomplete: "organization" },
  {
    name: "organization_slug",
    label: "Address (optional)",
    autocomplete: "off",
    help: "Used in your sign-in link. Made from the name unless you type one.",
  },
  { name: "display_name", label: "Your name", autocomplete: "name" },
];

/**
 * What was refused, above the form, each problem a link to its field, as GOV.UK's error summary is
 * (quality BRIEF, Forms on server pages); the first field with a problem takes focus.
 */
const summary = (problems: { name: keyof Typed; message: string }[]) =>
  problems.length
    ? html`<div role="alert" class="${ui.alertDestructive}"><p class="${ui.alertTitle}">${problems.length === 1 ? "Fix this to create the organization." : `Fix these ${problems.length} to create the organization.`}</p>
<ul class="${ui.alertDescription}">${problems.map((p) => html`<li><a href="#${p.name}" class="underline underline-offset-4">${p.message}</a></li>`)}</ul></div>`
    : "";

/**
 * The form: whose address it is, with the way to use another; the organization's name, its
 * address if the person types one, and the person's own; and the organizations the identity is
 * already in, each a sign-in, as Linear offers "Join existing workspace instead". Refused, the page
 * is titled "Error:" first, as GOV.UK's are, and says what to fix above the form.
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
  const problems = fields.flatMap((f) => {
    const message = view.issues.find((i) => i.path[0] === f.name)?.message;
    return message ? [{ name: f.name, message }] : [];
  });
  const heading = "Create your organization";
  return page(
    c,
    status,
    problems.length ? `Error: ${heading}` : heading,
    lead(
      heading,
      html`<p class="text-pretty">Signed in as ${view.email}. You will be its administrator.</p>
${anotherAddress}
${summary(problems)}
<form method="post" action="${SIGN_UP_PATH}" novalidate class="flex flex-col gap-4">
${fields.map((f) =>
  field(f.name, f.label, f.autocomplete, {
    typed: view.typed,
    problem: problems.find((p) => p.name === f.name)?.message,
    first: problems[0]?.name === f.name,
    ...(f.help ? { help: f.help } : {}),
  }),
)}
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
