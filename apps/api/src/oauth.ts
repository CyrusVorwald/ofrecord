import { whoami } from "@ofrecord/schemas/contracts/organization";
import { grantedScope, redirectAllowed, type Service } from "@ofrecord/service";
import type { Context, Env, Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { callerFrom, cookieAt, prefixOf, secure } from "./caller.ts";
import {
  badRequestPage,
  consentPage,
  notAllowedPage,
  type OrganizationChoice,
  sessionEndedPage,
} from "./oauth-pages.ts";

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
 * The Organization a person last connected a client in, which the consent page's chooser lists
 * first and marks, as Slack's and Attio's workspace pickers start at the last one used.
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

/**
 * What an authorization request is checked by before anything in it is trusted, as the MCP SDK's
 * reference server's first phase: a fault here is said on a page, never sent to the redirect URI.
 */
const ClientParams = z.object({
  client_id: z.string().min(1).max(4096),
  redirect_uri: z
    .string()
    .min(1)
    .max(2000)
    .refine((uri) => URL.canParse(uri)),
});

/**
 * The rest of it, checked once the Organization's list vouches for the client and its redirect URI
 * (the SDK's second phase), a fault going back there as OAuth names it. The challenge is the
 * base64url SHA-256 of a verifier, 43 characters (RFC 7636, section 4.2).
 */
const RequestParams = z.object({
  response_type: z.literal("code"),
  code_challenge_method: z.literal("S256"),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  scope: z.string().max(200).optional(),
  state: z.string().max(1000).optional(),
  resource: z.string().max(2000).optional(),
});
type AuthorizeRequest = z.infer<typeof RequestParams>;

/** The OAuth error each field of the second phase answers with when it is wrong, and why. */
const requestFaults: Record<string, [string, string]> = {
  response_type: ["unsupported_response_type", "Only the code flow is supported."],
  code_challenge_method: ["invalid_request", "PKCE with S256 is required."],
  code_challenge: ["invalid_request", "The code challenge must be an S256 PKCE challenge."],
};

/** The raw fields of a request as strings. */
type Fields = Record<string, string>;
type Caller = NonNullable<Awaited<ReturnType<typeof callerFrom>>>;
type Who = z.infer<typeof whoami.output>;
type AllowedClient = NonNullable<Awaited<ReturnType<Service["oauth"]["allowed"]>>>;
type OAuthScope = NonNullable<ReturnType<typeof grantedScope>>;
/**
 * How a client proves itself at the token and revocation endpoints, both read by
 * `clientAuthentication`: an MCP client is public (`none`); an installed App sends its secret, as
 * HTTP Basic or in the body, or an assertion it signs with its key (ADR 0014, section 1).
 */
const CLIENT_AUTH_METHODS = [
  "none",
  "client_secret_basic",
  "client_secret_post",
  "private_key_jwt",
] as const;
/** The algorithms an App's assertion may be signed with. */
const ASSERTION_ALGORITHMS = ["ES256", "RS256"] as const;

/** An answer at the client's redirect URI: an error, why, the state, and the issuer. */
type Back = (error: string, description: string) => string;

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
    token_endpoint_auth_methods_supported: [...CLIENT_AUTH_METHODS],
    token_endpoint_auth_signing_alg_values_supported: [...ASSERTION_ALGORITHMS],
    // Revocation takes the same proofs (RFC 7009, section 2.1; RFC 8414, section 2): a public
    // client names itself, and an App revokes its own token proving itself as at the token endpoint.
    revocation_endpoint_auth_methods_supported: [...CLIENT_AUTH_METHODS],
    revocation_endpoint_auth_signing_alg_values_supported: [...ASSERTION_ALGORITHMS],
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

  /** The person's session and Organization, or the answer that gets them there. */
  async function person(c: Context, fields: Fields, post: boolean) {
    const caller = await callerFrom(c, { service, publicUrl });
    if (!caller) {
      const here = post
        ? `/oauth/authorize?${new URLSearchParams(carried(fields))}`
        : `${new URL(c.req.url).pathname}${new URL(c.req.url).search}`;
      const signIn = `/auth/sign-in?return_to=${encodeURIComponent(here)}`;
      // A form post never answers with a redirect that leaves for the identity provider: the
      // browser holds every hop after a post to the page's form-action.
      return { answer: post ? sessionEndedPage(c, signIn) : c.redirect(signIn, 302) };
    }
    const who = whoami.output.parse((await service.execute("whoami", caller, {})).body);
    const organizations = await service.oauth.organizations(caller.session);
    const elsewhere = post ? null : switchTo(fields, who.organization.slug, organizations);
    if (elsewhere) return { answer: c.redirect(elsewhere, 302) };
    return {
      caller,
      who,
      chooser: choices(fields, who.organization.slug, organizations, lastOf(c, publicUrl)),
    };
  }

  /**
   * The first phase, before anything is trusted: the client id and redirect URI parse, the id is
   * one OfRecord knows, read from the id alone, and a registration's redirect URI is its own. A
   * fault is said on a page, and nothing is read from the network on the request's say-so.
   */
  function named(c: Context, fields: Fields | null) {
    const asked = fields ? ClientParams.safeParse(fields) : null;
    if (!fields || !asked?.success)
      return {
        page: badRequestPage(
          c,
          "The link does not name its client and where to go back to, or names one twice.",
        ),
      };
    const client = service.oauth.identify(asked.data.client_id);
    if (!client)
      return {
        page: badRequestPage(
          c,
          "That is not a client id OfRecord knows. Start connecting again from the client.",
        ),
      };
    if (client.redirectUris && !redirectAllowed(client.redirectUris, asked.data.redirect_uri))
      return { page: unregistered(c) };
    return { client, redirectUri: asked.data.redirect_uri, fields };
  }

  /**
   * The allowlist entry that vouches for the client in the person's Organization, at this redirect
   * URI, or the page that says why not: a client not allowed is refused and audited, with a way
   * back only to the person's own computer, since a client no one vouched for may name any other
   * site.
   */
  async function vouched(
    c: Context,
    signedIn: { caller: Caller; who: Who },
    client: { clientId: string; name: string },
    redirectUri: string,
    back: Back,
  ) {
    const { caller, who } = signedIn;
    const allowed = await service.oauth.allowed(caller.session, client.clientId);
    if (allowed && redirectAllowed(allowed.redirect_uris, redirectUri)) return { allowed };
    if (allowed) return { page: unregistered(c) };
    await service.oauth.recordRefusal(caller.session, {
      client_id: client.clientId,
      reason: "not_allowed",
    });
    return {
      page: notAllowedPage(c, {
        name: client.name,
        clientId: client.clientId,
        organization: who.organization.name,
        back: isLoopback(redirectUri)
          ? back("access_denied", "The organization has not allowed this client.")
          : null,
      }),
    };
  }

  /**
   * An authorization request, in the order RFC 9700, section 4.11.2, asks: nothing is sent to a
   * redirect URI until the Organization's list vouches for the client and that URI; until then a
   * fault is said on a page.
   */
  async function authorize(c: Context, asked: Fields | null, post: boolean) {
    const first = named(c, asked);
    if ("page" in first) return first.page;
    const { client, redirectUri, fields } = first;
    const session = await person(c, fields, post);
    if ("answer" in session) return session.answer;
    const back = backWith(redirectUri, RequestParams.shape.state.safeParse(fields.state).data);
    const entry = await vouched(c, session, client, redirectUri, back);
    if ("page" in entry) return entry.page;
    // From here the redirect URI is one the Organization allowed, so a fault is answered there.
    const request = requestOf(fields, resource, entry.allowed.access);
    if ("fault" in request) return c.redirect(back(...request.fault), 302);
    const { scope } = request;
    const { caller, who, chooser } = session;
    // A post connects to the Organization the page named: if the person's session moved to
    // another since, the page is shown again for the one they are in now.
    if (post && fields.organization === who.organization.slug && fields.decision)
      return decided(c, fields.decision, {
        caller,
        organization: who.organization.slug,
        allowed: entry.allowed,
        scope,
        request,
        redirectUri,
        back,
      });
    return consentPage(c, {
      path: "/oauth/authorize",
      fields: { ...carried(fields), organization: who.organization.slug },
      client: {
        name: entry.allowed.name,
        kind: entry.allowed.kind,
        clientId: entry.allowed.client_id,
      },
      redirectUri,
      organization: who.organization.name,
      member: caller.actor.displayName,
      scope,
      organizations: chooser,
    });
  }

  /** The person's choice on the consent page: a code at the redirect URI, or `access_denied`. */
  async function decided(
    c: Context,
    decision: string,
    to: {
      caller: Caller;
      organization: string;
      allowed: AllowedClient;
      scope: OAuthScope;
      request: AuthorizeRequest;
      redirectUri: string;
      back: Back;
    },
  ) {
    if (decision !== "allow")
      return c.redirect(to.back("access_denied", "The person did not connect the client."), 302);
    remember(c, to.organization, publicUrl);
    const code = await service.oauth.issueCode(to.caller.session, {
      client: to.allowed,
      scope: to.scope,
      resource,
      redirectUri: to.redirectUri,
      codeChallenge: to.request.code_challenge,
    });
    return c.redirect(backTo(to.redirectUri, { code, state: to.request.state, iss: issuer }), 302);
  }

  /** The answer to the client at its redirect URI with an error, the state, and the issuer. */
  const backWith =
    (redirectUri: string, state: string | undefined) => (error: string, description: string) =>
      backTo(redirectUri, { error, error_description: description, state, iss: issuer });

  app.get("/oauth/authorize", (c) => authorize(c, queryFields(c), false));
  // The consent form's post: same-origin, so the app's origin check guards it as any form.
  app.post("/oauth/authorize", async (c) => authorize(c, await fieldsOf(c), true));

  app.post("/oauth/token", async (c) => {
    const f = await fieldsOf(c);
    c.header("Cache-Control", "no-store");
    if (f.grant_type === "client_credentials") return clientCredentials(c, f);
    if (!f.client_id) return oauthError(c, 401, "invalid_client", "Name the client.");
    const answer = await tokenAnswer(service, f, f.client_id, resource);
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

  // RFC 7009: the client names itself, a public client by its `client_id` (section 2.1; OAuth
  // 2.1, section 2.4), and only a token issued to it ends; any other token, known or not, gets the
  // same answer, so it tells a caller nothing (section 2.2).
  app.post("/oauth/revoke", async (c) => {
    const f = await fieldsOf(c);
    c.header("Cache-Control", "no-store");
    // An App's token is revoked alone, by its own Installation proving itself with its client
    // credentials (RFC 7009, section 2.1; static review B5); any other is a connection's.
    if (f.token?.startsWith("apptoken_"))
      return (await revokeAppToken(c, f, f.token)) ?? c.body(null, 200);
    if (!f.client_id) return oauthError(c, 400, "invalid_request", "Name the client.");
    if (!service.oauth.identify(f.client_id))
      return oauthError(c, 401, "invalid_client", "That is not a client id OfRecord knows.");
    if (!f.token) return oauthError(c, 400, "invalid_request", "Send the token to revoke.");
    await service.oauth.revoke({ token: f.token, clientId: f.client_id });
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
    const clientId = at < 1 ? null : formDecoded(decoded.slice(0, at));
    const secret = at < 1 ? null : formDecoded(decoded.slice(at + 1));
    if (clientId === null || secret === null) return null;
    return { clientId, secret, assertion: undefined, assertionType: undefined };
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

/**
 * A client id or secret as HTTP Basic carries it, form-encoded (RFC 6749, section 2.3.1); null for
 * an encoding that does not decode, which then proves nothing.
 */
function formDecoded(part: string): string | null {
  try {
    return decodeURIComponent(part.replaceAll("+", " "));
  } catch {
    return null;
  }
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
 * The sign-in into another of the person's Organizations that a chooser link named, which comes
 * back to this request there; null when the request stays in the one they are signed in to. Only a
 * link reaches it (a GET), never the consent form's post.
 */
function switchTo(
  fields: Fields,
  current: string,
  organizations: readonly { slug: string }[],
): string | null {
  const chosen = fields.organization;
  if (!chosen || chosen === current || !organizations.some((o) => o.slug === chosen)) return null;
  const back = new URLSearchParams({ ...carried(fields), organization: chosen });
  return `/auth/sign-in?organization=${encodeURIComponent(chosen)}&return_to=${encodeURIComponent(`/oauth/authorize?${back}`)}`;
}

/** Remembers the Organization a person connected a client in, for the chooser's next start. */
const remember = (c: Context, slug: string, publicUrl: string) =>
  setCookie(c, LAST_ORGANIZATION_COOKIE, slug, {
    httpOnly: true,
    sameSite: "Lax",
    maxAge: 365 * 24 * 60 * 60,
    ...cookieAt(secure(publicUrl), "/oauth"),
  });
const lastOf = (c: Context, publicUrl: string) =>
  getCookie(c, LAST_ORGANIZATION_COOKIE, prefixOf(secure(publicUrl), "/oauth"));

/** The fields of the request the consent form and a chooser link carry, as they were asked. */
const carried = (fields: Fields): Record<string, string> =>
  Object.fromEntries(
    AUTHORIZE_FIELDS.flatMap((k) => (fields[k] === undefined ? [] : [[k, fields[k]]])),
  );

/**
 * The person's other Organizations, for one in more than one: each a link to this request there,
 * the one they last connected a client in first and marked, as Slack's and Attio's workspace
 * pickers start at the last one used. Links, not a field of the consent form, so switching is a
 * plain navigation the page's form-action never judges.
 */
function choices(
  fields: Fields,
  current: string,
  organizations: { slug: string; name: string }[],
  last: string | undefined,
): OrganizationChoice[] | null {
  if (organizations.length < 2) return null;
  return organizations
    .filter((o) => o.slug !== current)
    .map((o) => ({
      name: o.name,
      href: `/oauth/authorize?${new URLSearchParams({ ...carried(fields), organization: o.slug })}`,
      last: o.slug === last,
    }))
    .sort((a, b) => Number(b.last) - Number(a.last));
}

/** A redirect URI the client never registered, said on a page and never followed. */
const unregistered = (c: Context) =>
  badRequestPage(c, "The link names an address its client did not register.");

/** Whether a redirect URI is on the person's own computer (RFC 8252, section 7.3). */
const isLoopback = (uri: string) =>
  ["localhost", "127.0.0.1", "[::1]"].includes(new URL(uri).hostname);

/**
 * The second phase of a request from a client the Organization allowed: its fields as OAuth asks,
 * or the error and why, which go back to the client (RFC 6749, section 4.1.2.1).
 */
function requestOf(
  fields: Fields,
  resource: string,
  access: "read" | "write",
): (AuthorizeRequest & { scope: OAuthScope }) | { fault: [string, string] } {
  const parsed = RequestParams.safeParse(fields);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    return { fault: requestFaults[field] ?? ["invalid_request", `The ${field} is not valid.`] };
  }
  // RFC 8707: the resource, when named, is this MCP endpoint or an address under it.
  const named = parsed.data.resource;
  if (named && named !== resource && !named.startsWith(`${resource}/`))
    return { fault: ["invalid_target", "OfRecord issues tokens for its MCP endpoint only."] };
  const scope = grantedScope(parsed.data.scope, access);
  if (!scope) return { fault: ["invalid_scope", "OfRecord issues read and write."] };
  return { ...parsed.data, scope };
}

/** A GET's query as fields, or null when a parameter is named more than once (RFC 6749, section 3.1). */
function queryFields(c: Context): Fields | null {
  const all = c.req.queries();
  if (Object.values(all).some((values) => values.length > 1)) return null;
  return Object.fromEntries(Object.entries(all).map(([k, v]) => [k, v[0] as string]));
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
function tokenAnswer(
  service: Service,
  f: Record<string, string>,
  clientId: string,
  resource: string,
) {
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
