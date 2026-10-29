import {
  Client,
  type OAuthClientProvider,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import type { Person } from "@ofrecord/service/testing";
import type { TestApp } from "./app.ts";

/**
 * An MCP client as Claude Code sets one up (its CHANGELOG): the official SDK's client over
 * streamable HTTP, an OAuth provider that registers at sign-in, asks no scope unless told, and
 * redirects to a loopback address on `127.0.0.1`. Requests reach the app in process. The person's
 * consent is given through the app's own pages with their session, as a browser would.
 */
export interface McpTestClient {
  client: Client;
  /** The client id the server issued at registration. */
  clientId(): string;
  /** The authorization address the client last sent the person to. */
  lastAuthorization(): URL | null;
  /**
   * The person answers the sign-in the client last asked for, as Claude Code's re-authenticate
   * prompt does when a server asks for more scope; the client's next call carries the new token.
   */
  reauthorize(): Promise<void>;
  /** Connects again at another address under the same sign-in, as a client given a second server URL would. */
  at(path: string): Promise<Client>;
  close(): Promise<void>;
}

export const LOOPBACK_REDIRECT = "http://127.0.0.1:43123/callback";

export interface ConnectOptions {
  person: Person;
  /** The address under the origin: `/mcp`, `/mcp/readonly`, `/mcp/x/<toolset>`. */
  path?: string;
  /** The scope the client asks; none, as Claude Code asks none, when absent. */
  scope?: string;
  /** Whether the client negotiates the 2026-07-28 protocol, as Claude Code does by default. */
  modern?: boolean;
  /** Called with the client id once registered, before consent: an administrator allows it here. */
  beforeConsent?: (clientId: string) => Promise<void>;
  /** The name the client registers under; "Claude Code (test)" when absent. */
  clientName?: string;
  /** A `Cookie` header for the person's web session; the test app's own when absent. */
  cookie?: string;
  /**
   * The client opens an address for the person (URL-mode elicitation), as a client that declares
   * `elicitation.url` does: called with the address and the message shown beside it, then the
   * client answers that it was opened.
   */
  opensUrl?: (url: string, message: string) => Promise<void>;
}

/** A provider that keeps everything in memory, as a client process would for one server. */
function memoryProvider(scope: string | undefined, name: string) {
  let info: { client_id: string } | undefined;
  let tokens: { access_token: string; token_type: string } | undefined;
  let verifier = "";
  let authorization: URL | null = null;
  const provider: OAuthClientProvider = {
    get redirectUrl() {
      return LOOPBACK_REDIRECT;
    },
    get clientMetadata() {
      return {
        client_name: name,
        redirect_uris: [LOOPBACK_REDIRECT],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        ...(scope ? { scope } : {}),
      };
    },
    clientInformation: () => info,
    saveClientInformation: (saved) => {
      info = saved as { client_id: string };
    },
    tokens: () => tokens as never,
    saveTokens: (saved) => {
      tokens = saved as typeof tokens;
    },
    redirectToAuthorization: (url) => {
      authorization = url;
    },
    saveCodeVerifier: (v) => {
      verifier = v;
    },
    codeVerifier: () => verifier,
  };
  return {
    provider,
    clientId: () => info?.client_id ?? "",
    authorization: () => authorization,
  };
}

/**
 * The person's answer on the consent page: opens it with their session, then posts Connect, and
 * answers what the server sent the browser back with: the code, the state, and the issuer.
 */
export async function consent(t: TestApp, url: URL, cookie: string): Promise<URLSearchParams> {
  const page = await t.app.request(`${url.pathname}${url.search}`, { headers: { cookie } });
  if (page.status !== 200)
    throw new Error(`consent page answered ${page.status}: ${await page.text()}`);
  const html = await page.text();
  const fields = [...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map(
    (m): [string, string] => [m[1] as string, decode(m[2] as string)],
  );
  const answered = await t.postForm("/oauth/authorize", [...fields, ["decision", "allow"]], {
    cookie,
  });
  const location = answered.headers.get("location");
  if (answered.status !== 302 || !location) throw new Error(`consent answered ${answered.status}`);
  const params = new URL(location).searchParams;
  if (!params.get("code")) throw new Error(`no code in ${location}`);
  return params;
}

const decode = (value: string) =>
  value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

/** The app as the network: every request the SDK makes reaches it in process. */
export const appFetch = (t: TestApp) => (input: string | URL | Request, init?: RequestInit) =>
  Promise.resolve(t.app.request(input instanceof Request ? input : new Request(input, init)));

export async function connectMcp(t: TestApp, options: ConnectOptions): Promise<McpTestClient> {
  const origin = new URL(t.profile.publicUrl).origin;
  const url = new URL(`${origin}${options.path ?? "/mcp"}`);
  const memory = memoryProvider(options.scope, options.clientName ?? "Claude Code (test)");
  const cookie = options.cookie ?? (await t.cookieFor(options.person));
  const transport = (at: URL = url) =>
    new StreamableHTTPClientTransport(at, {
      authProvider: memory.provider,
      fetch: appFetch(t),
    });
  const make = () => {
    const made = new Client(
      { name: "claude-code", version: "test" },
      {
        ...(options.modern ? { versionNegotiation: { mode: "auto" as const } } : {}),
        ...(options.opensUrl ? { capabilities: { elicitation: { url: {} } } } : {}),
      },
    );
    const opens = options.opensUrl;
    if (opens)
      made.setRequestHandler("elicitation/create", async (request) => {
        const params = request.params as { url?: string; message?: string };
        await opens(String(params.url), String(params.message));
        return { action: "accept" as const };
      });
    return made;
  };
  let client = make();
  let current = transport();
  const first = current;
  try {
    await client.connect(first);
  } catch (error) {
    if (!(error instanceof UnauthorizedError)) throw error;
    await options.beforeConsent?.(memory.clientId());
    const authorization = memory.authorization();
    if (!authorization) throw new Error("the client was not sent to sign in");
    await first.finishAuth(await consent(t, authorization, cookie));
    client = make();
    current = transport();
    await client.connect(current);
  }
  return {
    get client() {
      return client;
    },
    clientId: memory.clientId,
    lastAuthorization: memory.authorization,
    reauthorize: async () => {
      const authorization = memory.authorization();
      if (!authorization) throw new Error("the client did not ask to sign in again");
      await current.finishAuth(await consent(t, authorization, cookie));
    },
    at: async (path) => {
      await client.close();
      client = make();
      current = transport(new URL(`${origin}${path}`));
      await client.connect(current);
      return client;
    },
    close: () => client.close(),
  };
}
