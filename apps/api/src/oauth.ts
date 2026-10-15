import { grantedScope, isServiceError, redirectAllowed, type Service } from "@ofrecord/service";
import type { Context, Env, Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { callerFrom } from "./caller.ts";
import { badRequestPage, consentPage, notAllowedPage } from "./oauth-pages.ts";

/**
 * OfRecord as the OAuth 2.1 authorization server for its MCP endpoint (docs/security.md, OAuth;
 * DECISIONS.md, the entry on the MCP server). The person signs in through the identity port as on
 * the web, `/auth/sign-in`, and nothing else: the consent page needs their web session. Discovery
 * follows RFC 9728 (protected resource metadata) and RFC 8414 (authorization server metadata);
 * clients name themselves by a metadata document or register (RFC 7591); codes are bound to PKCE
 * S256, the redirect URI, and the resource (RFC 8707); the answer names the issuer (RFC 9207).
 */
const MCP_PATH = "/mcp";
const SCOPES = ["read", "write"] as const;

export interface OAuthDeps {
  service: Service;
  publicUrl: string;
  /** Whether clients may name themselves by a metadata document (the profile's shape). */
  metadataDocuments: boolean;
}

/** The deployment's issuer, its MCP resource, and their metadata addresses. */
export function endpoints(publicUrl: string) {
  const origin = new URL(publicUrl).origin;
  return {
    issuer: origin,
    resource: `${origin}${MCP_PATH}`,
    resourceMetadata: `${origin}/.well-known/oauth-protected-resource${MCP_PATH}`,
  };
}

/** The `WWW-Authenticate` an MCP request without a working token, or with too little scope, answers. */
export function challenge(
  publicUrl: string,
  error?: "invalid_token" | "insufficient_scope",
  scopes: readonly string[] = SCOPES,
  path: string = MCP_PATH,
) {
  const resourceMetadata = `${endpoints(publicUrl).issuer}/.well-known/oauth-protected-resource${path}`;
  const parts = [
    ...(error ? [`error="${error}"`] : []),
    ...(error === "insufficient_scope"
      ? [`error_description="This needs the write scope. Connect again to allow changes."`]
      : []),
    `resource_metadata="${resourceMetadata}"`,
    `scope="${scopes.join(" ")}"`,
  ];
  return `Bearer ${parts.join(", ")}`;
}

/** The form or JSON body of a POST as strings. */
async function fieldsOf(c: Context): Promise<Record<string, string>> {
  const type = c.req.header("content-type") ?? "";
  if (/^application\/json\b/i.test(type)) {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return {};
    return Object.fromEntries(
      Object.entries(body).filter((e): e is [string, string] => typeof e[1] === "string"),
    );
  }
  const form = await c.req.parseBody().catch(() => ({}));
  return Object.fromEntries(
    Object.entries(form).filter((e): e is [string, string] => typeof e[1] === "string"),
  );
}

const oauthError = (c: Context, status: 400 | 401 | 429, error: string, description: string) => {
  c.header("Cache-Control", "no-store");
  return c.json({ error, error_description: description }, status);
};

/** The address a sign-in answers the client at, with the issuer (RFC 9207) and the client's state. */
function backTo(redirectUri: string, params: Record<string, string | undefined>): string {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  return url.toString();
}

/**
 * The Organization a person last connected a client in, which the consent page's chooser starts
 * at, as Slack's and Attio's workspace pickers start at the last one used.
 */
const LAST_ORGANIZATION_COOKIE = "ofrecord_oauth_organization";

/** The fields of an authorization request that the consent form carries back. */
const AUTHORIZE_FIELDS = [
  "response_type",
  "client_id",
  "redirect_uri",
  "code_challenge",
  "code_challenge_method",
  "state",
  "scope",
  "resource",
] as const;

type AuthorizeRequest = Partial<Record<(typeof AUTHORIZE_FIELDS)[number] | "organization", string>>;

export function bindOAuth(app: Hono<Env>, deps: OAuthDeps): void {
  const { service, publicUrl } = deps;
  const { issuer, resource } = endpoints(publicUrl);

  // Each address's document names that address as its resource, since a client checks the two
  // match (Gemini CLI refuses a mismatch); a token for any of them is a token for the endpoint.
  const protectedResource = (path: string) => ({
    resource: `${issuer}${path}`,
    authorization_servers: [issuer],
    scopes_supported: [...SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "OfRecord",
  });
  // RFC 9728 puts the metadata at the well-known address with the resource's path after it; the
  // bare address answers too, for clients that ask the origin.
  const prefix = "/.well-known/oauth-protected-resource";
  for (const path of [prefix, `${prefix}/mcp`, `${prefix}/mcp/*`])
    app.get(path, (c) => c.json(protectedResource(c.req.path.slice(prefix.length) || MCP_PATH)));

  const authorizationServer = {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token", "client_credentials"],
    code_challenge_methods_supported: ["S256"],
    // An MCP client is public (`none`); an installed App proves itself (ADR 0014, section 1).
    token_endpoint_auth_methods_supported: [
      "none",
      "client_secret_basic",
      "client_secret_post",
      "private_key_jwt",
    ],
    token_endpoint_auth_signing_alg_values_supported: ["ES256", "RS256"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [...SCOPES],
    client_id_metadata_document_supported: deps.metadataDocuments,
    authorization_response_iss_parameter_supported: true,
    protected_resources: [resource],
  };
  for (const path of [
    "/.well-known/oauth-authorization-server",
    "/.well-known/oauth-authorization-server/mcp",
  ])
    app.get(path, (c) => c.json(authorizationServer));

  app.post("/oauth/register", async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object")
      return oauthError(c, 400, "invalid_client_metadata", "Send the registration as JSON.");
    const registered = service.oauth.register(body as Record<string, unknown>);
    if (!registered.ok) return oauthError(c, 400, registered.error, registered.message);
    const { client } = registered;
    c.header("Cache-Control", "no-store");
    return c.json(
      {
        client_id: client.clientId,
        client_name: client.name,
        redirect_uris: client.redirectUris,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
      201,
    );
  });

  /**
   * Checks an authorization request in the order OAuth asks: a client and redirect URI that cannot
   * be trusted are said on a page, never sent on; anything after is answered at the redirect URI.
   */
  async function checked(
    c: Context,
    asked: AuthorizeRequest,
  ): Promise<
    | { page: Response | Promise<Response> }
    | { redirect: string }
    | { client: Awaited<ReturnType<Service["oauth"]["describe"]>> }
  > {
    if (!asked.client_id || !asked.redirect_uri)
      return { page: badRequestPage(c, "The link does not name its client.") };
    let client: Awaited<ReturnType<Service["oauth"]["describe"]>>;
    try {
      client = await service.oauth.describe(asked.client_id);
    } catch (error) {
      if (isServiceError(error)) return { page: badRequestPage(c, error.message) };
      throw error;
    }
    if (!redirectAllowed(client.redirectUris, asked.redirect_uri))
      return { page: badRequestPage(c, "The link names an address its client did not register.") };
    const problem = requestProblem(asked, resource);
    if (problem)
      return {
        redirect: backTo(asked.redirect_uri, {
          error: problem[0],
          error_description: problem[1],
          state: asked.state,
          iss: issuer,
        }),
      };
    return { client };
  }

  /** The person's session, or the way to sign in and come back here. */
  async function signedIn(
    c: Context,
  ): Promise<
    { caller: NonNullable<Awaited<ReturnType<typeof callerFrom>>> } | { redirect: string }
  > {
    const caller = await callerFrom(c, { service });
    if (caller) return { caller };
    const here = new URL(c.req.url);
    return {
      redirect: `/auth/sign-in?return_to=${encodeURIComponent(`${here.pathname}${here.search}`)}`,
    };
  }

  /**
   * The person consenting, signed in, in the Organization they chose: a person in more than one
   * chooses which the client connects to, and choosing another signs them in to it first, the
   * consent page coming back there.
   */
  async function person(c: Context, asked: AuthorizeRequest) {
    const session = await signedIn(c);
    if ("redirect" in session) return session;
    const { caller } = session;
    const who = (await service.execute("whoami", caller, {})).body as {
      organization: { name: string; slug: string };
    };
    const organizations = await service.oauth.organizations(caller.session);
    const place = placeOf(c, asked, who.organization.slug, organizations);
    if ("redirect" in place) return place;
    return { caller, who, chooser: place.chooser };
  }

  async function authorize(c: Context, asked: AuthorizeRequest, decision: string | undefined) {
    const check = await checked(c, asked);
    if ("page" in check) return check.page;
    if ("redirect" in check) return c.redirect(check.redirect, 302);
    const { client } = check;
    const session = await person(c, asked);
    if ("redirect" in session) return c.redirect(session.redirect, 302);
    const { caller, who, chooser } = session;
    const allowed = await service.oauth.allowed(caller.session, client.clientId);
    const back = (error: string, description: string) =>
      backTo(asked.redirect_uri as string, {
        error,
        error_description: description,
        state: asked.state,
        iss: issuer,
      });
    if (!allowed) {
      await service.oauth.recordRefusal(caller.session, {
        client_id: client.clientId,
        reason: "not_allowed",
      });
      return notAllowedPage(c, {
        name: client.name,
        clientId: client.clientId,
        organization: who.organization.name,
        back: back("access_denied", "The organization has not allowed this client."),
      });
    }
    const scope = grantedScope(asked.scope, allowed.access);
    if (!scope) return c.redirect(back("invalid_scope", "OfRecord issues read and write."), 302);
    if (decision === "deny")
      return c.redirect(back("access_denied", "The person did not connect the client."), 302);
    if (decision === "allow") {
      remember(c, who.organization.slug, publicUrl);
      const code = await service.oauth.issueCode(caller.session, {
        client: allowed,
        scope,
        resource,
        redirectUri: asked.redirect_uri as string,
        codeChallenge: asked.code_challenge as string,
      });
      return c.redirect(
        backTo(asked.redirect_uri as string, { code, state: asked.state, iss: issuer }),
        302,
      );
    }
    return consentPage(c, {
      path: "/oauth/authorize",
      fields: carried(asked),
      client: { name: client.name, kind: client.kind, clientId: client.clientId },
      redirectHost: new URL(asked.redirect_uri as string).host,
      organization: who.organization.name,
      member: caller.actor.displayName,
      scope,
      organizations: chooser,
    });
  }

  app.get("/oauth/authorize", (c) => authorize(c, c.req.query() as AuthorizeRequest, undefined));
  // The consent form's post: same-origin, so the app's origin check guards it as any form.
  app.post("/oauth/authorize", async (c) => {
    const fields = await fieldsOf(c);
    return authorize(c, fields as AuthorizeRequest, fields.decision);
  });

  app.post("/oauth/token", async (c) => {
    const f = await fieldsOf(c);
    c.header("Cache-Control", "no-store");
    if (f.grant_type === "client_credentials") return clientCredentials(c, f);
    if (!f.client_id) return oauthError(c, 401, "invalid_client", "Name the client.");
    const answer = await tokenAnswer(service, f, resource);
    if (!answer)
      return oauthError(
        c,
        400,
        "unsupported_grant_type",
        "Use authorization_code or refresh_token.",
      );
    if (!answer.ok) return oauthError(c, 400, answer.error, answer.description);
    return c.json(answer.tokens);
  });

  /**
   * An App's own credential (ADR 0014, section 1): its secret, in the body or as Basic, or an
   * assertion it signed with its own key, as GitHub Apps sign one (RFC 6749 4.4; RFC 7523).
   */
  async function clientCredentials(c: Context, f: Record<string, string>) {
    const client = clientAuthentication(c, f);
    if (!client) return oauthError(c, 401, "invalid_client", "Name the client and prove it.");
    if (client.assertionType !== undefined && client.assertionType !== JWT_ASSERTION)
      return oauthError(c, 400, "invalid_request", "Use the jwt-bearer client assertion type.");
    const issued = await service.apps.issueToken({
      clientId: client.clientId,
      clientSecret: client.secret,
      assertion: client.assertion,
      scope: f.scope,
      audience: [`${issuer}/oauth/token`, issuer],
    });
    if (issued.ok) return c.json(issued.tokens);
    // Too many failures for one client: slowed, as RFC 6585 says (static review B9).
    const status =
      issued.error === "invalid_client" ? 401 : issued.error === "slow_down" ? 429 : 400;
    return oauthError(c, status, issued.error, issued.description);
  }

  /** Revokes an App's token once its Installation proved itself; answers the refusal, if any. */
  async function revokeAppToken(c: Context, f: Record<string, string>, token: string) {
    const client = clientAuthentication(c, f);
    if (!client) return oauthError(c, 401, "invalid_client", "Name the client and prove it.");
    const revoked = await service.apps.revoke({
      token,
      clientId: client.clientId,
      clientSecret: client.secret,
      assertion: client.assertion,
      audience: [`${issuer}/oauth/token`, issuer],
    });
    if (revoked.ok) return undefined;
    const status =
      revoked.error === "invalid_client" ? 401 : revoked.error === "slow_down" ? 429 : 400;
    return oauthError(c, status, revoked.error, revoked.description);
  }

  // RFC 7009: the same answer for any token, known or not, so it tells a caller nothing.
  app.post("/oauth/revoke", async (c) => {
    const f = await fieldsOf(c);
    // An App's token is revoked alone, by its own Installation proving itself (RFC 7009,
    // section 2.1; static review B5); any other is a connection's.
    if (f.token?.startsWith("apptoken_")) {
      const refused = await revokeAppToken(c, f, f.token);
      if (refused) return refused;
    } else if (f.token) await service.oauth.revoke(f.token);
    c.header("Cache-Control", "no-store");
    return c.body(null, 200);
  });
}

/** The JWT client assertion type of RFC 7523, section 2.2. */
const JWT_ASSERTION = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";

/**
 * Who a client credentials request says it is and how it proves it: `client_id` and
 * `client_secret` in the body or as HTTP Basic (RFC 6749, section 2.3.1), or a signed
 * `client_assertion`, whose `iss` names the client when the body does not. Null when it names none.
 */
function clientAuthentication(c: Context, f: Record<string, string>) {
  const basic = /^Basic\s+(.+)$/i.exec(c.req.header("authorization") ?? "")?.[1];
  if (basic) {
    const decoded = Buffer.from(basic, "base64").toString("utf8");
    const at = decoded.indexOf(":");
    if (at < 1) return null;
    return {
      clientId: decodeURIComponent(decoded.slice(0, at)),
      secret: decodeURIComponent(decoded.slice(at + 1)),
      assertion: undefined,
      assertionType: undefined,
    };
  }
  const assertion = f.client_assertion;
  const issuer = assertion ? assertionIssuer(assertion) : undefined;
  const clientId = f.client_id ?? issuer;
  if (!clientId) return null;
  return {
    clientId,
    secret: f.client_secret,
    assertion,
    assertionType: assertion ? (f.client_assertion_type ?? "") : undefined,
  };
}

/** An assertion's `iss`, read without trusting it; the service checks the signature. */
function assertionIssuer(assertion: string): string | undefined {
  try {
    const claims = JSON.parse(Buffer.from(assertion.split(".")[1] ?? "", "base64url").toString());
    return typeof claims?.iss === "string" ? claims.iss : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The sign-in into another of the person's Organizations that the chooser named, which comes back
 * to this request there; null when the request stays in the one they are signed in to.
 */
function switchTo(
  asked: AuthorizeRequest,
  current: string,
  organizations: readonly { slug: string }[],
): string | null {
  const chosen = asked.organization;
  if (!chosen || chosen === current || !organizations.some((o) => o.slug === chosen)) return null;
  const back = new URLSearchParams();
  for (const k of AUTHORIZE_FIELDS) if (asked[k] !== undefined) back.set(k, asked[k]);
  back.set("organization", chosen);
  return `/auth/sign-in?organization=${encodeURIComponent(chosen)}&return_to=${encodeURIComponent(`/oauth/authorize?${back}`)}`;
}

/** Remembers the Organization a person connected a client in, for the chooser's next start. */
const remember = (c: Context, slug: string, publicUrl: string) =>
  setCookie(c, LAST_ORGANIZATION_COOKIE, slug, {
    httpOnly: true,
    sameSite: "Lax",
    secure: new URL(publicUrl).protocol === "https:",
    path: "/oauth",
    maxAge: 365 * 24 * 60 * 60,
  });
const lastOf = (c: Context) => getCookie(c, LAST_ORGANIZATION_COOKIE);

/** The fields of the request the consent form carries back, as they were asked. */
const carried = (asked: AuthorizeRequest): Record<string, string> =>
  Object.fromEntries(
    AUTHORIZE_FIELDS.flatMap((k) => (asked[k] === undefined ? [] : [[k, asked[k] as string]])),
  );

/**
 * Where a consent goes: a sign-in into the Organization the chooser named, or the consent page
 * here with the chooser, for a person in more than one, starting at the one named or last used.
 */
function placeOf(
  c: Context,
  asked: AuthorizeRequest,
  current: string,
  organizations: { slug: string; name: string }[],
):
  | { redirect: string }
  | { chooser: { items: { slug: string; name: string }[]; chosen: string } | null } {
  const elsewhere = switchTo(asked, current, organizations);
  if (elsewhere) return { redirect: elsewhere };
  const last = asked.organization ?? lastOf(c);
  return {
    chooser:
      organizations.length > 1
        ? { items: organizations, chosen: startingOrganization(organizations, current, last) }
        : null,
  };
}

/**
 * Where the chooser starts: the Organization the request or the last connection named, when the
 * person is a Member of it, else the one they are signed in to.
 */
function startingOrganization(
  organizations: readonly { slug: string }[],
  current: string,
  last: string | undefined,
): string {
  return last && organizations.some((o) => o.slug === last) ? last : current;
}

/** What is wrong with an authorization request from a trusted client, as OAuth names it, or null. */
function requestProblem(asked: AuthorizeRequest, resource: string): [string, string] | null {
  if (asked.response_type !== "code")
    return ["unsupported_response_type", "Only the code flow is supported."];
  if (!asked.code_challenge || asked.code_challenge_method !== "S256")
    return ["invalid_request", "PKCE with S256 is required."];
  // RFC 8707: the resource, when named, is this MCP endpoint or an address under it.
  const named = asked.resource;
  if (named && named !== resource && !named.startsWith(`${resource}/`))
    return ["invalid_target", "OfRecord issues tokens for its MCP endpoint only."];
  return null;
}

/** A resource under the MCP endpoint, such as `/mcp/readonly`, is the endpoint's (RFC 8707). */
function normalResource(asked: string | undefined, resource: string): string | undefined {
  if (asked === undefined) return undefined;
  return asked.startsWith(`${resource}/`) ? resource : asked;
}

const missing = (description: string) => ({
  ok: false as const,
  error: "invalid_request" as const,
  description,
});

/** The token endpoint's two grants (RFC 6749 sections 4.1.3 and 6); null for any other. */
function tokenAnswer(service: Service, f: Record<string, string>, resource: string) {
  const clientId = f.client_id as string;
  const asked = normalResource(f.resource, resource);
  if (f.grant_type === "authorization_code") {
    if (!f.code || !f.code_verifier || !f.redirect_uri)
      return missing("Send the code, its verifier, and the redirect URI.");
    return service.oauth.exchangeCode({
      code: f.code,
      codeVerifier: f.code_verifier,
      clientId,
      redirectUri: f.redirect_uri,
      resource: asked,
    });
  }
  if (f.grant_type === "refresh_token") {
    if (!f.refresh_token) return missing("Send the refresh token.");
    return service.oauth.refresh({ refreshToken: f.refresh_token, clientId, resource: asked });
  }
  return null;
}
