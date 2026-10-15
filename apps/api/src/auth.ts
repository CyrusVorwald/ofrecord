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
import type { Context, Env, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { html } from "hono/html";
import { z } from "zod";
import { type CallerDeps, callerFrom, SESSION_COOKIE, WEB_CHANNEL } from "./caller.ts";
import { header, lead, page } from "./pages.ts";
import * as ui from "./styles/classes.gen.ts";

/**
 * Sign-in through the identity port and the session cookie (docs/api-surface.md, Authentication;
 * docs/security.md, sessions). The values the two halves of the OIDC flow share travel in a short
 * cookie encrypted through the KMS port, so nothing about a sign-in in progress is stored.
 */
export const SIGN_IN_COOKIE = "ofrecord_signin";
const SIGN_IN_TTL_SECONDS = 10 * 60;

export interface AuthDeps extends CallerDeps {
  service: Pick<Service, "sessions" | "signIn" | "findOrganization">;
  clock: Clock;
  ports: Ports;
  publicUrl: string;
  defaultOrganizationSlug: string | undefined;
}

const Pending = z.object({
  state: z.string(),
  nonce: z.string(),
  codeVerifier: z.string(),
  organization: z.string(),
  returnTo: z.string(),
  startedAt: z.number(),
});
export type Pending = z.infer<typeof Pending>;

/** Same-origin paths only, so a sign-in never lands on another site; the browser's own parsing decides. */
/** How the provider says the person signed in, each part null when it said nothing. */
const signInOf = (claims: IdentityClaims): SignIn => ({
  methods: claims.authMethods ?? null,
  contextClass: claims.authContextClass ?? null,
  at: claims.authTime ?? null,
});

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
  return path.startsWith("//") ? "/" : path;
}

const secure = (publicUrl: string) => new URL(publicUrl).protocol === "https:";

/** Seals the values a sign-in in progress carries; exported so a test can mint an expired one. */
export async function seal(ports: Ports, pending: Pending): Promise<string> {
  const bytes = await ports.kms.encrypt({
    plaintext: new TextEncoder().encode(JSON.stringify(pending)),
    context: { purpose: "sign-in" },
  });
  return Buffer.from(bytes).toString("base64url");
}

async function unseal(ports: Ports, sealed: string): Promise<Pending | null> {
  try {
    const bytes = await ports.kms.decrypt({
      ciphertext: new Uint8Array(Buffer.from(sealed, "base64url")),
      context: { purpose: "sign-in" },
    });
    return Pending.parse(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return null;
  }
}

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
  if (isPortError(error)) return isPortError(error, "discovery_failed") ? 503 : 403;
  if (!isServiceError(error)) return 500;
  if (error.status === 404) return 404;
  if (error.status < 500) return 403;
  return error.status === 503 ? 503 : 500;
}

export function bindAuth(app: Hono<Env>, deps: AuthDeps): void {
  const redirectUri = `${new URL(deps.publicUrl).origin}/auth/callback`;
  const signInPath = (organization: string, fresh = false) =>
    `/auth/sign-in?organization=${encodeURIComponent(organization)}${fresh ? "&prompt=login" : ""}`;

  /** No organization named, or a name no organization can have: the fallback, if any, is a way on. */
  const whichOrganization = (c: Context, named: string | undefined) =>
    failurePage(
      c,
      400,
      "Which organization?",
      named ? "That is not an organization's name." : "Name the organization to sign in to.",
      { tryAgain: deps.defaultOrganizationSlug ? "/auth/sign-in" : undefined },
    );

  /** A failure that refused no one: the provider or a service is away (503), or broke (500). */
  const unavailable = (c: Context, status: 500 | 503, error: unknown, tryAgain: string) => {
    if (status === 503) {
      return failurePage(c, 503, "Sign-in is unavailable", (error as Error).message, { tryAgain });
    }
    console.error(c.get("requestId"), error);
    return failurePage(
      c,
      500,
      "Sign-in did not complete",
      "Something went wrong. Try again later.",
      {
        tryAgain,
      },
    );
  };

  app.get("/auth/sign-in", async (c) => {
    const organization = c.req.query("organization") || deps.defaultOrganizationSlug;
    if (!organization || !organizationSlug.test(organization)) {
      return whichOrganization(c, organization);
    }
    const loginHint = c.req.query("login_hint");
    let start: SignInStart;
    try {
      start = await deps.ports.identity.beginSignIn({
        redirectUri,
        ...(loginHint ? { loginHint } : {}),
        ...(c.req.query("prompt") === "login" ? { prompt: "login" as const } : {}),
      });
    } catch (error) {
      return unavailable(c, isPortError(error) ? 503 : 500, error, signInPath(organization));
    }
    const pending: Pending = {
      state: start.state,
      nonce: start.nonce,
      codeVerifier: start.codeVerifier,
      organization,
      returnTo: safeReturnTo(c.req.query("return_to"), deps.publicUrl),
      startedAt: deps.clock.now().getTime(),
    };
    setCookie(c, SIGN_IN_COOKIE, await seal(deps.ports, pending), {
      httpOnly: true,
      sameSite: "Lax",
      secure: secure(deps.publicUrl),
      path: "/auth",
      maxAge: SIGN_IN_TTL_SECONDS,
    });
    return c.redirect(start.url, 302);
  });

  app.get("/auth/callback", async (c) => {
    const sealed = getCookie(c, SIGN_IN_COOKIE);
    deleteCookie(c, SIGN_IN_COOKIE, { path: "/auth" });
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
      setCookie(c, SESSION_COOKIE, created.token, {
        httpOnly: true,
        sameSite: "Lax",
        secure: secure(deps.publicUrl),
        path: "/",
        maxAge: SESSION_TTL_SECONDS,
      });
      return c.redirect(pending.returnTo, 302);
    } catch (error) {
      // Only a refusal is recorded, and only a refusal asks the provider for credentials again.
      const status = failureStatus(error);
      if (status === 500 || status === 503) {
        return unavailable(c, status, error, signInPath(pending.organization));
      }
      const { code, message } = error as { code: string; message: string };
      // Audited, and on the request's access log line, where an operator reading the server sees it.
      c.set("accessNote", `sign_in.failed: ${code}`);
      await deps.service.sessions.recordFailure({
        organizationSlug: pending.organization,
        reason: code,
        channel: WEB_CHANNEL,
      });
      const organization = await deps.service.findOrganization(pending.organization);
      return failurePage(c, status, "Sign-in did not complete", message, {
        tryAgain: signInPath(pending.organization, true),
        organization: organization?.name,
      });
    }
  });

  app.post("/auth/sign-out", async (c) => {
    const caller = await callerFrom(c, deps);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    if (!caller) return c.redirect("/", 303);
    const { idToken } = await deps.service.sessions.revoke({
      resolved: { id: caller.sessionId, session: caller.session, actor: caller.actor },
      channel: WEB_CHANNEL,
    });
    // The session is over whatever the provider says; a provider that cannot be reached is not an error here.
    let provider: string | null = null;
    try {
      provider = await deps.ports.identity.signOutUrl({
        postSignOutRedirectUri: `${new URL(deps.publicUrl).origin}/`,
      });
    } catch (error) {
      if (!isPortError(error)) throw error;
    }
    if (!provider) return c.redirect("/", 303);
    const url = new URL(provider);
    if (idToken) url.searchParams.set("id_token_hint", idToken);
    return c.redirect(url.toString(), 303);
  });
}
