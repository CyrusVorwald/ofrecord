import {
  type Clock,
  type IdentityClaims,
  isPortError,
  type Ports,
  type SignInStart,
} from "@ofrecord/ports";
import {
  isServiceError,
  organizationSlug,
  SESSION_TTL_SECONDS,
  type Service,
  type SignIn,
} from "@ofrecord/service";
import { seal as sealed, unseal as unsealed } from "@ofrecord/service/sealed";
import type { Context, Env, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { html } from "hono/html";
import { z } from "zod";
import {
  apiErrorOf,
  type CallerDeps,
  callerFrom,
  cookieAt,
  logFailure,
  SESSION_COOKIE,
  secure,
  TAB_SESSION_COOKIE,
  WEB_CHANNEL,
} from "./caller.ts";
import { header, lead, page } from "./pages.ts";
import * as ui from "./styles/classes.gen.ts";

/** The page sign-out ends on. */
const SIGNED_OUT = "/auth/signed-out";

/**
 * Sign-in through the identity port and the session cookie (docs/api-surface.md, Authentication;
 * docs/security.md, sessions). The values the two halves of the OIDC flow share travel in a short
 * cookie encrypted through the KMS port, so nothing about a sign-in in progress is stored.
 */
export const SIGN_IN_COOKIE = "ofrecord_signin";
/** Where self-serve sign-up starts and its form posts (sign-up.ts). */
export const SIGN_UP_PATH = "/auth/sign-up";
const SIGN_IN_TTL_SECONDS = 10 * 60;

export interface AuthDeps extends CallerDeps {
  service: Pick<Service, "sessions" | "signIn" | "findOrganization">;
  clock: Clock;
  ports: Ports;
  publicUrl: string;
  defaultOrganizationSlug: string | undefined;
  /**
   * Where a sign-in started for a sign-up ends (sign-up.ts): the provider's verified claims, never
   * a session, since no Member holds them yet. Absent, no sign-in may be for a sign-up.
   */
  signedUp?: (c: Context, claims: IdentityClaims) => Promise<Response>;
}

const Pending = z.object({
  state: z.string(),
  nonce: z.string(),
  codeVerifier: z.string(),
  /** A sign-in to a Member, or a sign-up's proof of the address, which names no organization. */
  intent: z.enum(["sign-in", "sign-up"]).default("sign-in"),
  organization: z.string(),
  returnTo: z.string(),
  startedAt: z.number(),
});
/** What a sign-in in progress carries, as sealed: a sign-in unless it says it is a sign-up. */
export type Pending = z.input<typeof Pending>;

/** How the provider says the person signed in, each part null when it said nothing. */
export const signInOf = (claims: IdentityClaims): SignIn => ({
  methods: claims.authMethods ?? null,
  contextClass: claims.authContextClass ?? null,
  at: claims.authTime ?? null,
});

/**
 * The longest return address a sign-in keeps: it rides sealed in the sign-in cookie, which a
 * browser drops past 4,096 bytes, about 2,780 characters of it once sealed.
 */
const RETURN_TO_MOST = 2000;

/**
 * Same-origin paths only, so a sign-in never lands on another site; the browser's own parsing
 * decides. One too long to keep keeps its path alone, and a path too long goes home.
 */
export function safeReturnTo(value: string | undefined, publicUrl: string): string {
  if (!value) return "/";
  const origin = new URL(publicUrl).origin;
  let parsed: URL;
  try {
    parsed = new URL(value, origin);
  } catch {
    return "/";
  }
  if (parsed.origin !== origin || !value.startsWith("/")) return "/";
  // Normalising can turn "/.//host" into "//host", which a browser reads as another site.
  const path = `${parsed.pathname}${parsed.search}${parsed.hash}`;
  if (path.startsWith("//")) return "/";
  if (path.length <= RETURN_TO_MOST) return path;
  return parsed.pathname.length <= RETURN_TO_MOST ? parsed.pathname : "/";
}

/** The session cookie a completed sign-in, or sign-up, sets. */
export function setSessionCookie(c: Context, token: string, publicUrl: string) {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "Lax",
    maxAge: SESSION_TTL_SECONDS,
    ...cookieAt(secure(publicUrl), "/"),
  });
}

/** Seals `value` through the KMS port for one `purpose`, as a cookie's value (`sealed.ts`). */
export const sealFor = (
  ports: Pick<Ports, "kms">,
  purpose: string,
  value: unknown,
): Promise<string> => sealed(ports.kms, value, { purpose });

/** What `sealFor` sealed for `purpose`, read as `schema`; null for anything else. */
export const unsealFor = <T>(
  ports: Pick<Ports, "kms">,
  purpose: string,
  text: string,
  schema: z.ZodType<T>,
): Promise<T | null> => unsealed(ports.kms, schema, text, { purpose }).catch(() => null);

/** Seals the values a sign-in in progress carries; exported so a test can mint an expired one. */
export const seal = (ports: Ports, pending: Pending) => sealFor(ports, "sign-in", pending);

const unseal = (ports: Ports, sealed: string) => unsealFor(ports, "sign-in", sealed, Pending);

/**
 * A small server-rendered page for a sign-in that did not complete; no script, one link. It names
 * the Organization when the sign-in named one that exists.
 */
function failurePage(
  c: Context,
  status: 400 | 403 | 404 | 500 | 503,
  title: string,
  body: string,
  options: { tryAgain?: string | undefined; organization?: string | undefined } = {},
) {
  return page(
    c,
    status,
    title,
    html`${options.organization ? header(options.organization) : ""}
${lead(
  title,
  html`<p class="text-pretty">${body}</p>
${options.tryAgain ? html`<a href="${options.tryAgain}" class="${ui.button}">Try signing in again</a>` : ""}`,
)}`,
  );
}

/**
 * How a sign-in that reached the identity provider ended: refused (403, or 404 for an Organization
 * not found), or not refused at all, the provider or a service being away (503) or failing (500).
 */
function failureStatus(error: unknown): 403 | 404 | 500 | 503 {
  if (isPortError(error)) return isPortError(error, "unavailable") ? 503 : 403;
  if (!isServiceError(error)) return 500;
  if (error.status === 404) return 404;
  if (error.status < 500) return 403;
  return error.status === 503 ? 503 : 500;
}

/** A failure that refused no one: the provider or a service is away (503), or broke (500). */
function unavailable(c: Context, status: 500 | 503, error: unknown, tryAgain: string) {
  if (status === 503) {
    // Nothing was refused, so no sign_in.failed is recorded; the log says the provider was away.
    const code = isPortError(error) ? error.code : apiErrorOf(error).code;
    console.warn(`${String(c.get("requestId"))} sign_in.unavailable: ${code}`);
    return failurePage(c, 503, "Sign-in is unavailable", (error as Error).message, { tryAgain });
  }
  logFailure(String(c.get("requestId")), error);
  return failurePage(c, 500, "Sign-in did not complete", "Something went wrong. Try again later.", {
    tryAgain,
  });
}

/**
 * Sends the browser to the identity provider, the values the callback checks sealed in a short
 * cookie: for a sign-in to `organization`, or for a sign-up (sign-up.ts), which names none. The
 * person's address and `prompt=login`, when the request gives them, go to the provider.
 */
export async function startSignIn(
  c: Context,
  deps: Pick<AuthDeps, "ports" | "publicUrl" | "clock">,
  start: { intent: Pending["intent"]; organization: string; returnTo: string; tryAgain: string },
) {
  const redirectUri = `${new URL(deps.publicUrl).origin}/auth/callback`;
  const loginHint = c.req.query("login_hint");
  let begun: SignInStart;
  try {
    begun = await deps.ports.identity.beginSignIn({
      redirectUri,
      ...(loginHint ? { loginHint } : {}),
      ...(c.req.query("prompt") === "login" ? { prompt: "login" as const } : {}),
    });
  } catch (error) {
    return unavailable(c, isPortError(error) ? 503 : 500, error, start.tryAgain);
  }
  const pending: Pending = {
    state: begun.state,
    nonce: begun.nonce,
    codeVerifier: begun.codeVerifier,
    intent: start.intent,
    organization: start.organization,
    returnTo: start.returnTo,
    startedAt: deps.clock.now().getTime(),
  };
  // On path `/`, so on HTTPS it is `__Host-`: a sibling subdomain cannot plant its own sign-in.
  setCookie(c, SIGN_IN_COOKIE, await seal(deps.ports, pending), {
    httpOnly: true,
    sameSite: "Lax",
    maxAge: SIGN_IN_TTL_SECONDS,
    ...cookieAt(secure(deps.publicUrl), "/"),
  });
  return c.redirect(begun.url, 302);
}

/**
 * A callback that did not complete: the provider or a service away or broken (500, 503), refused
 * by no one; or a refusal, recorded in the organization a sign-in named, which asks the provider
 * for credentials again. A sign-up starts again from its own page and names no organization.
 */
async function didNotComplete(
  c: Context,
  deps: AuthDeps,
  pending: z.output<typeof Pending>,
  error: unknown,
) {
  const status = failureStatus(error);
  const again = (fresh: boolean) =>
    pending.intent === "sign-up"
      ? `${SIGN_UP_PATH}${fresh ? "?prompt=login" : ""}`
      : signInPath(pending.organization, fresh);
  if (status === 500 || status === 503) return unavailable(c, status, error, again(false));
  const { code, message } = error as { code: string; message: string };
  // Audited, and on the request's access log line, where an operator reading the server sees it.
  c.set("accessNote", `sign_in.failed: ${code}`);
  if (pending.intent === "sign-in")
    await deps.service.sessions.recordFailure({
      organizationSlug: pending.organization,
      reason: code,
      channel: WEB_CHANNEL,
    });
  const organization = await deps.service.findOrganization(pending.organization);
  return failurePage(c, status, "Sign-in did not complete", message, {
    tryAgain: again(true),
    organization: organization?.name,
  });
}

/** The sign-in of an organization, asking the provider for credentials again when `fresh`. */
const signInPath = (organization: string, fresh = false) =>
  `/auth/sign-in?organization=${encodeURIComponent(organization)}${fresh ? "&prompt=login" : ""}`;

export function bindAuth(app: Hono<Env>, deps: AuthDeps): void {
  const redirectUri = `${new URL(deps.publicUrl).origin}/auth/callback`;

  /** No organization named, or a name no organization can have: the fallback, if any, is a way on. */
  const whichOrganization = (c: Context, named: string | undefined) =>
    failurePage(
      c,
      400,
      "Which organization?",
      named ? "That is not an organization's name." : "Name the organization to sign in to.",
      { tryAgain: deps.defaultOrganizationSlug ? "/auth/sign-in" : undefined },
    );

  app.get("/auth/sign-in", async (c) => {
    const organization = c.req.query("organization") || deps.defaultOrganizationSlug;
    if (!organization || !organizationSlug.test(organization)) {
      return whichOrganization(c, organization);
    }
    return startSignIn(c, deps, {
      intent: "sign-in",
      organization,
      returnTo: safeReturnTo(c.req.query("return_to"), deps.publicUrl),
      tryAgain: signInPath(organization),
    });
  });

  app.get("/auth/callback", async (c) => {
    const at = cookieAt(secure(deps.publicUrl), "/");
    const sealed = getCookie(c, SIGN_IN_COOKIE, at.prefix);
    deleteCookie(c, SIGN_IN_COOKIE, at);
    const pending = sealed ? await unseal(deps.ports, sealed) : null;
    const now = deps.clock.now();
    if (!pending || now.getTime() - pending.startedAt > SIGN_IN_TTL_SECONDS * 1000) {
      return failurePage(
        c,
        400,
        "Sign-in did not complete",
        "The sign-in took too long or started somewhere else.",
        {
          tryAgain: deps.defaultOrganizationSlug
            ? signInPath(deps.defaultOrganizationSlug)
            : undefined,
        },
      );
    }
    // The provider answered on the public URL; the request may have reached this process through a proxy.
    const incoming = new URL(c.req.url);
    const callbackUrl = new URL(redirectUri);
    callbackUrl.search = incoming.search;
    try {
      const claims = await deps.ports.identity.completeSignIn({
        redirectUri,
        callbackUrl,
        state: pending.state,
        nonce: pending.nonce,
        codeVerifier: pending.codeVerifier,
      });
      // A sign-up's proof of the address goes on to make the organization; no Member holds it yet.
      if (pending.intent === "sign-up" && deps.signedUp) return await deps.signedUp(c, claims);
      const signedIn = await deps.service.signIn({
        organizationSlug: pending.organization,
        claims,
      });
      const created = await deps.service.sessions.create({
        signedIn,
        idToken: claims.idToken,
        // What the provider said of this sign-in, which each Decision it records keeps.
        signIn: signInOf(claims),
        channel: WEB_CHANNEL,
      });
      setSessionCookie(c, created.token, deps.publicUrl);
      return c.redirect(pending.returnTo, 302);
    } catch (error) {
      return didNotComplete(c, deps, pending, error);
    }
  });

  // Where sign-out ends: a page that says so, as Slack's sign-in page does, with the way back in
  // (wave 7); the identity provider returns here after its own sign-out.
  app.get(SIGNED_OUT, (c) =>
    page(
      c,
      200,
      "You have signed out",
      lead("You have signed out", [
        html`<p class="text-pretty">You are no longer signed in to OfRecord on this browser.</p>`,
        html`<a href="/" class="${ui.button}">Sign in again</a>`,
      ]),
    ),
  );

  app.post("/auth/sign-out", async (c) => {
    const caller = await callerFrom(c, deps);
    // The web app's session cookie and the Teams tab's partitioned one: the answer cannot tell
    // which this browser holds, and a deletion that names no cookie it holds is nothing.
    const at = cookieAt(secure(deps.publicUrl), "/");
    deleteCookie(c, SESSION_COOKIE, at);
    deleteCookie(c, SESSION_COOKIE, { ...at, ...TAB_SESSION_COOKIE });
    if (!caller) return c.redirect(SIGNED_OUT, 303);
    const { idToken } = await deps.service.sessions.revoke({
      resolved: { id: caller.sessionId, session: caller.session, actor: caller.actor },
      channel: WEB_CHANNEL,
    });
    // The session is over whatever the provider says; a provider that cannot be reached is not an error here.
    let provider: string | null = null;
    try {
      provider = await deps.ports.identity.signOutUrl({
        postSignOutRedirectUri: `${new URL(deps.publicUrl).origin}${SIGNED_OUT}`,
      });
    } catch (error) {
      if (!isPortError(error)) throw error;
    }
    if (!provider) return c.redirect(SIGNED_OUT, 303);
    const url = new URL(provider);
    if (idToken) url.searchParams.set("id_token_hint", idToken);
    return c.redirect(url.toString(), 303);
  });
}
