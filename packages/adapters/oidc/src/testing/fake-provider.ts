import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";

/**
 * A minimal OpenID provider for tests: discovery, JWKS, an authorization endpoint that answers at
 * once, and a token endpoint issuing RS256 ID tokens. `shape` and `discovery` let a test bend
 * the claims and the discovery document.
 */
export interface FakeProvider {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Applied to the ID token claims before signing. */
  shape: (claims: Record<string, unknown>) => Record<string, unknown>;
  /** When set, the authorization endpoint answers with this error instead of a code. */
  authorizationError?: string;
  /** When set, the token endpoint answers with this status and OAuth error. */
  tokenError?: { status: number; error: string };
  /** Sign the token with a key the JWKS does not publish. */
  unpublishedKey?: boolean;
  /** Applied to the discovery document before it is sent. */
  discovery: (doc: Record<string, unknown>) => Record<string, unknown>;
  /** Applied to the signed ID token before it is sent, to garble it. */
  idToken: (jwt: string) => string;
  /** When set, the token endpoint answers with this status and plain text. */
  tokenBody?: { status: number; text: string };
  requests: { path: string; body?: URLSearchParams }[];
  close(): Promise<void>;
}

const b64 = (input: Buffer | string) => Buffer.from(input).toString("base64url");

function signJwt(claims: Record<string, unknown>, key: KeyObject, kid: string): string {
  const header = b64(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
  const payload = b64(JSON.stringify(claims));
  const signature = sign("sha256", Buffer.from(`${header}.${payload}`), key);
  return `${header}.${payload}.${b64(signature)}`;
}

export async function startFakeProvider(): Promise<FakeProvider> {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = "test-key";
  const jwk = {
    ...(publicKey.export({ format: "jwk" }) as Record<string, string>),
    kid,
    use: "sig",
    alg: "RS256",
  };
  const codes = new Map<string, { nonce?: string; challenge?: string; redirectUri: string }>();

  // The handler reads the provider through this binding, which the listen below fills in.
  let provider: FakeProvider;
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", provider.issuer);
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/.well-known/openid-configuration") {
      provider.requests.push({ path: url.pathname });
      return json(
        200,
        provider.discovery({
          issuer: provider.issuer,
          authorization_endpoint: `${provider.issuer}/authorize`,
          token_endpoint: `${provider.issuer}/token`,
          jwks_uri: `${provider.issuer}/jwks`,
          end_session_endpoint: `${provider.issuer}/logout`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
        }),
      );
    }
    if (url.pathname === "/jwks") return json(200, { keys: [jwk] });
    if (url.pathname === "/authorize") {
      provider.requests.push({ path: url.pathname });
      const redirect = new URL(url.searchParams.get("redirect_uri") ?? "");
      const state = url.searchParams.get("state");
      if (state) redirect.searchParams.set("state", state);
      if (provider.authorizationError) {
        redirect.searchParams.set("error", provider.authorizationError);
      } else {
        const code = randomBytes(8).toString("hex");
        const nonce = url.searchParams.get("nonce");
        const challenge = url.searchParams.get("code_challenge");
        codes.set(code, {
          ...(nonce ? { nonce } : {}),
          ...(challenge ? { challenge } : {}),
          redirectUri: redirect.origin + redirect.pathname,
        });
        redirect.searchParams.set("code", code);
      }
      res.writeHead(302, { location: redirect.toString() });
      return res.end();
    }
    if (url.pathname === "/token") {
      const body = new URLSearchParams(await text(req));
      provider.requests.push({ path: url.pathname, body });
      if (provider.tokenError) {
        return json(provider.tokenError.status, { error: provider.tokenError.error });
      }
      const granted = codes.get(body.get("code") ?? "");
      if (
        body.get("grant_type") !== "authorization_code" ||
        !granted ||
        body.get("client_id") !== provider.clientId ||
        body.get("client_secret") !== provider.clientSecret ||
        body.get("redirect_uri") !== granted.redirectUri ||
        createHash("sha256")
          .update(body.get("code_verifier") ?? "")
          .digest("base64url") !== granted.challenge
      ) {
        return json(400, { error: "invalid_grant" });
      }
      if (provider.tokenBody !== undefined) {
        res.writeHead(provider.tokenBody.status, { "content-type": "text/plain" });
        return res.end(provider.tokenBody.text);
      }
      const now = Math.floor(Date.now() / 1000);
      const claims = provider.shape({
        iss: provider.issuer,
        sub: "user-123",
        aud: provider.clientId,
        iat: now,
        exp: now + 300,
        ...(granted.nonce ? { nonce: granted.nonce } : {}),
        email: "approver@example.com",
        email_verified: true,
        name: "Ada Approver",
      });
      const key = provider.unpublishedKey
        ? generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey
        : privateKey;
      const idToken = signJwt(claims, key, kid);
      return json(200, {
        access_token: randomBytes(8).toString("hex"),
        token_type: "Bearer",
        expires_in: 300,
        id_token: provider.idToken(idToken),
      });
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  provider = {
    issuer: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    clientId: "test-client",
    clientSecret: "test-secret",
    shape: (c) => c,
    discovery: (doc) => doc,
    idToken: (jwt) => jwt,
    requests: [],
    close: () => new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
  return provider;
}
