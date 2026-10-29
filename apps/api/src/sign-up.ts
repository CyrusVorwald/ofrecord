import { uuidv7 } from "@ofrecord/db/ids";
import type { Clock, IdentityClaims, Ports } from "@ofrecord/ports";
import type { Issue } from "@ofrecord/schemas";
import { isUsZone } from "@ofrecord/schemas/working-calendar";
import {
  type Joinable,
  type Service,
  type SignUpOutcome,
  type SignUpRefusal,
  windowLimiter,
} from "@ofrecord/service";
import type { Context, Env, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { html, raw } from "hono/html";
import { z } from "zod";
import {
  SIGN_UP_PATH,
  sealFor,
  setSessionCookie,
  signInOf,
  startSignIn,
  unsealFor,
} from "./auth.ts";
import { cookieAt, secure, WEB_CHANNEL } from "./caller.ts";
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
    time_zone: text(body.time_zone),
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

/** Who a post signed in, as the service answers it. */
type SignUpSignedIn = Extract<SignUpOutcome, { signedIn: unknown }>["signedIn"];

/** What the form holds as posted, so a page with its problems keeps what was typed. */
interface Typed {
  time_zone: string;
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
  // On path `/`, so on HTTPS it is `__Host-`: it holds a verified identity, which a sibling
  // subdomain must not be able to plant for a person to sign up as.
  const signUpCookie = cookieAt(secure(deps.publicUrl), "/");
  const addressOf = (c: Context) => limitKey(clientAddress(c, deps.signUp.proxyHops ?? 0));

  const verified = async (c: Context): Promise<Verified | null> => {
    const sealed = getCookie(c, SIGN_UP_COOKIE, signUpCookie.prefix);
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
    const joinable = await deps.service.signUp.joinable(claims, deps.signUp.blockedDomains);
    const address = deps.service.signUp.address(claims, deps.signUp.blockedDomains);
    // A government address makes no organization here, but may join one its domain lets in.
    if ("refused" in address && !(address.refused === "government" && joinable.length > 0))
      return refusedPage(c, address.refused, claims, deps);
    if ("refused" in address) return joinPage(c, claims.email ?? "", joinable);
    return formPage(c, 200, {
      email: address.email,
      typed: {
        organization_name: "",
        organization_slug: "",
        display_name: claims.name ?? "",
        time_zone: "",
      },
      issues: [],
      memberOf: await deps.service.signUp.organizationsOf(claims),
      joinable,
    });
  });

  /**
   * A post's verified sign-in, its client address, and now; or the page that ends it: not offered,
   * the sign-in gone, or the address over its window.
   */
  const posted = async (c: Context) => {
    if (!deps.signUp.offered) return { page: notOffered(c) };
    const held = await verified(c);
    if (!held) return { page: expired(c) };
    const address = addressOf(c);
    const now = deps.clock.now();
    if (fromAddress.slowed(address, now)) return { page: limitedPage(c) };
    return { held, claims: claimsOf(held), address, now };
  };

  /** Signs the person in to what the post made or joined, and lands them on `/`. */
  const signedInTo = async (c: Context, signedIn: SignUpSignedIn, claims: IdentityClaims) => {
    const session = await deps.service.sessions.create({
      signedIn,
      idToken: claims.idToken,
      signIn: signInOf(claims),
      channel: WEB_CHANNEL,
    });
    deleteCookie(c, SIGN_UP_COOKIE, signUpCookie);
    setSessionCookie(c, session.token, deps.publicUrl);
    // Getting started, or the joined organization's home.
    return c.redirect("/", 303);
  };

  // Joining an organization the address's domain lets in (owner, 22 October), on the same verified
  // sign-in and the same limits as making one.
  app.post(`${SIGN_UP_PATH}/join`, async (c) => {
    const at = await posted(c);
    if ("page" in at) return at.page;
    const { claims, address, now } = at;
    const body = await c.req.parseBody();
    const outcome = await deps.service.signUp.join({
      claims,
      slug: typeof body.organization === "string" ? body.organization : "",
      channel: WEB_CHANNEL,
      blocked: deps.signUp.blockedDomains,
      perDay: deps.signUp.perDay.identity,
    });
    if ("limited" in outcome) return limitedPage(c);
    if ("refused" in outcome)
      return notice(
        c,
        403,
        "You cannot join that organization",
        joinRefusals[outcome.refused],
        html`<a href="${SIGN_UP_PATH}" class="${textLink}">Back</a>`,
      );
    fromAddress.count(address, now);
    return signedInTo(c, outcome.signedIn, claims);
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
      joinable: await deps.service.signUp.joinable(claims, deps.signUp.blockedDomains),
    });
  };

  app.post(SIGN_UP_PATH, async (c) => {
    const at = await posted(c);
    if ("page" in at) return at.page;
    const { held, claims, address, now } = at;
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
    return signedInTo(c, outcome.signedIn, claims);
  });

  return async (c, claims) => {
    const held = heldOf(claims, deps.clock.now().getTime());
    setCookie(c, SIGN_UP_COOKIE, await sealFor(deps.ports, "sign-up", held), {
      httpOnly: true,
      sameSite: "Lax",
      maxAge: SIGN_UP_TTL_SECONDS,
      ...signUpCookie,
    });
    return c.redirect(SIGN_UP_PATH, 302);
  };
}

/** Why a join was refused, said to the person (review B2). */
const joinRefusals = {
  "not-joinable":
    "Its administrators have not let addresses at your domain join. Ask one of them to invite you.",
  removed: "An administrator removed this address. Ask them to invite you again.",
  elsewhere:
    "This address is already a member there under another sign-in. Sign in with that account instead.",
} as const;

/** A post whose verified sign-in is gone: too old, or begun in another browser. */
const expired = (c: Context) =>
  notice(
    c,
    400,
    "Sign-up did not complete",
    "The sign-up took too long or started somewhere else.",
    html`<a href="${SIGN_UP_PATH}" class="${textLink}">Start again</a>`,
  );

/**
 * The organizations the address's domain lets join, each a button that joins it, as Slack lists
 * "Workspaces you can join" and Linear the workspaces of an approved domain (owner, 22 October).
 */
const joinList = (joinable: Joinable[]) =>
  joinable.length
    ? html`<div class="flex flex-col gap-2"><p class="text-pretty">Your address lets you join:</p>
<ul class="flex flex-col gap-2">${joinable.map(
        (o) =>
          html`<li><form method="post" action="${SIGN_UP_PATH}/join"><input type="hidden" name="organization" value="${o.slug}"><button type="submit" class="${ui.buttonOutline}">Join ${o.name}</button></form></li>`,
      )}</ul></div>`
    : "";

/** Only joining: a government address, which makes no organization here, whose domain may join one. */
function joinPage(c: Context, email: string, joinable: Joinable[]) {
  const heading = "Join your organization";
  return page(
    c,
    200,
    heading,
    lead(
      heading,
      html`<p class="text-pretty">Signed in as ${email}.</p>
${anotherAddress}
${joinList(joinable)}`,
    ),
  );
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
      `OfRecord sets up an organization for a government address (.gov, .mil, fed.us, or a state's .us) as an assisted install, so its records are kept under your agency's rules.`,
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
  if (name === "time_zone") return zoneField(view, error, help);
  return html`<div class="flex flex-col gap-2"><label for="${name}" class="${ui.label}">${label}</label>
${view.help ? html`<p id="${help}" class="text-sm text-pretty text-muted-foreground">${view.help}</p>` : ""}${fieldProblem(error, view.problem)}<input id="${name}" type="text" name="${name}" value="${view.typed[name]}" autocomplete="${autocomplete}"${describedBy(error, view.problem, help)}${view.first ? html` autofocus` : ""} data-size="touch" class="${ui.input}"></div>`;
};

/** Every time zone this runtime knows, those of the United States first, as the form offers them. */
const zones = (() => {
  const all = Intl.supportedValuesOf("timeZone");
  return { us: all.filter(isUsZone), rest: all.filter((z) => !isUsZone(z)) };
})();

/**
 * The time zone the organization's deadlines count in (owner, 22 October), chosen on the form,
 * since a server page runs no script to read the browser's; its calendar is then Monday to Friday
 * with the zone's country's holidays, set as the organization is made.
 */
function zoneField(
  view: { typed: Typed; problem: string | undefined; first: boolean; help?: string },
  error: string,
  help: string,
) {
  const chosen = view.typed.time_zone;
  const option = (z: string) =>
    html`<option value="${z}"${z === chosen ? html` selected` : ""}>${z.replaceAll("_", " ")}</option>`;
  return html`<div class="flex flex-col gap-2"><label for="time_zone" class="${ui.label}">Time zone</label>
${view.help ? html`<p id="${help}" class="text-sm text-pretty text-muted-foreground">${view.help}</p>` : ""}${fieldProblem(error, view.problem)}<div class="${ui.selectWrapper}" data-size="touch"><select id="time_zone" name="time_zone"${describedBy(error, view.problem, help)}${view.first ? html` autofocus` : ""} data-size="touch" class="${ui.select}">${chosen ? "" : html`<option value="" selected disabled>Choose the time zone</option>`}<optgroup label="United States">${zones.us.map(option)}</optgroup><optgroup label="Everywhere else">${zones.rest.map(option)}</optgroup></select>${raw(ui.selectIcon)}</div></div>`;
}

/** The form's fields, in order: the summary and the first problem's focus follow it. */
const fields: { name: keyof Typed; label: string; autocomplete: string; help?: string }[] = [
  { name: "organization_name", label: "Organization name", autocomplete: "organization" },
  {
    name: "organization_slug",
    label: "Web address (optional)",
    autocomplete: "off",
    help: "Your sign-in link ends with it, such as kettle-basin. Left empty, it is made from the name.",
  },
  { name: "display_name", label: "Your name", autocomplete: "name" },
  {
    name: "time_zone",
    label: "Time zone",
    autocomplete: "off",
    help: "Deadlines count in it, Monday to Friday, skipping the country's public holidays where OfRecord knows them. You can change each later.",
  },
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
    joinable: Joinable[];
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
${joinList(view.joinable)}
${summary(problems)}
<form method="post" action="${SIGN_UP_PATH}" novalidate class="flex flex-col gap-4">
${fields.map((f) =>
  field(f.name, f.label, f.autocomplete, {
    typed: view.typed,
    problem: problems.find((p) => p.name === f.name)?.message,
    // The first problem's field, else the organization's name, the first thing to type.
    first: problems.length ? problems[0]?.name === f.name : f.name === "organization_name",
    ...(f.help ? { help: f.help } : {}),
  }),
)}
<button type="submit" class="${ui.button}">Create organization</button>
</form>
<p class="flex flex-wrap items-center gap-x-2 text-sm">Not ${view.email}? ${anotherAddress}</p>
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
