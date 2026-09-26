import type { Db } from "@ofrecord/db";
import { isPortError, type Ports } from "@ofrecord/ports";
import {
  createSession,
  isServiceError,
  recordSignInFailure,
  revokeSession,
  SESSION_TTL_SECONDS,
  signIn,
} from "@ofrecord/service";
import type { Context, Env, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { html } from "hono/html";
import { z } from "zod";
import { type CallerDeps, callerFrom, SESSION_COOKIE, WEB_CHANNEL } from "./caller.ts";

/**
 * Sign-in through the identity port and the session cookie (docs/api-surface.md, Authentication;
 * docs/security.md, sessions). The values the two halves of the OIDC flow share travel in a short
 * cookie encrypted through the KMS port, so nothing about a sign-in in progress is stored.
 */
export const SIGN_IN_COOKIE = "ofrecord_signin";
const SIGN_IN_TTL_SECONDS = 10 * 60;

export interface AuthDeps extends CallerDeps {
  db: Db;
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

const slug = /^[a-z][a-z0-9-]*$/;

/** Same-origin paths only, so a sign-in never lands on another site; the browser's own parsing decides. */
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
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

const secure = (publicUrl: string) => new URL(publicUrl).protocol === "https:";

/** Seals the values a sign-in in progress carries; exported so a test can mint an expired one. */
export async function seal(ports: Ports, pending: Pending): Promise<string> {
  const bytes = await ports.kms.encrypt({
    keyId: ports.kms.keyId,
    plaintext: new TextEncoder().encode(JSON.stringify(pending)),
    context: { purpose: "sign-in" },
  });
  return Buffer.from(bytes).toString("base64url");
}

async function unseal(ports: Ports, sealed: string): Promise<Pending | null> {
  try {
    const bytes = await ports.kms.decrypt({
      keyId: ports.kms.keyId,
      ciphertext: new Uint8Array(Buffer.from(sealed, "base64url")),
      context: { purpose: "sign-in" },
    });
    return Pending.parse(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return null;
  }
}

/** A small server-rendered page for a sign-in that did not complete; no script, one link. */
function page(c: Context, status: 400 | 403 | 404, title: string, body: string, tryAgain?: string) {
  return c.html(
    html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head>
<body style="font: 16px/1.5 system-ui, sans-serif; margin: 2rem auto; max-width: 32rem; padding: 0 1rem;">
<h1 style="font-size: 1.25rem;">${title}</h1><p>${body}</p>
${tryAgain ? html`<p><a href="${tryAgain}">Try signing in again</a></p>` : ""}
</body></html>`,
    status,
  );
}

export function bindAuth(app: Hono<Env>, deps: AuthDeps): void {
  const redirectUri = `${new URL(deps.publicUrl).origin}/auth/callback`;
  const signInPath = (organization: string) =>
    `/auth/sign-in?organization=${encodeURIComponent(organization)}`;

  app.get("/auth/sign-in", async (c) => {
    const organization = c.req.query("organization") ?? deps.defaultOrganizationSlug;
    if (!organization || !slug.test(organization)) {
      return page(c, 400, "Which organization?", "Name the organization to sign in to.");
    }
    const start = await deps.ports.identity.beginSignIn({
      redirectUri,
      ...(c.req.query("login_hint") ? { loginHint: c.req.query("login_hint") as string } : {}),
    });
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
      return page(
        c,
        400,
        "Sign-in did not complete",
        "The sign-in took too long or started somewhere else.",
        deps.defaultOrganizationSlug ? signInPath(deps.defaultOrganizationSlug) : undefined,
      );
    }
    // The provider answered on the public URL; the request may have reached this process through a proxy.
    const incoming = new URL(c.req.url);
    const callbackUrl = new URL(redirectUri);
    callbackUrl.search = incoming.search;
    const fail = async (status: 400 | 403 | 404, reason: string, body: string) => {
      await recordSignInFailure(deps.db, {
        organizationSlug: pending.organization,
        reason,
        channel: WEB_CHANNEL,
        now,
      });
      return page(c, status, "Sign-in did not complete", body, signInPath(pending.organization));
    };
    try {
      const claims = await deps.ports.identity.completeSignIn({
        redirectUri,
        callbackUrl,
        state: pending.state,
        nonce: pending.nonce,
        codeVerifier: pending.codeVerifier,
      });
      const signedIn = await signIn(deps.db, { organizationSlug: pending.organization, claims });
      const created = await createSession(deps.db, deps.ports.kms, {
        signedIn,
        idToken: claims.idToken,
        channel: WEB_CHANNEL,
        now,
      });
      setCookie(c, SESSION_COOKIE, created.token, {
        httpOnly: true,
        sameSite: "Lax",
        secure: secure(deps.publicUrl),
        path: "/",
        maxAge: SESSION_TTL_SECONDS,
      });
      return c.redirect(safeReturnTo(pending.returnTo, deps.publicUrl), 302);
    } catch (error) {
      if (isPortError(error)) return fail(403, error.code, error.message);
      if (isServiceError(error)) {
        return fail(error.status === 404 ? 404 : 403, error.code, error.message);
      }
      throw error;
    }
  });

  app.post("/auth/sign-out", async (c) => {
    const caller = await callerFrom(c, deps);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    if (!caller) return c.redirect("/", 303);
    const resolved = {
      id: caller.sessionId,
      session: caller.session,
      actor: caller.actor,
      member: caller.member,
      expiresAt: deps.clock.now(),
    };
    const { idToken } = await revokeSession(deps.db, deps.ports.kms, {
      resolved,
      channel: WEB_CHANNEL,
      now: deps.clock.now(),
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
