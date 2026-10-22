import type { PortErrorCode } from "./errors.ts";
import { type Answered, vendorClient } from "./fetch.ts";
import { isJsonObject, type JsonObject } from "./json.ts";

/**
 * The delegated sign-in helpers: the authorization code flow with PKCE every adapter that reads as
 * a person signs them in with, a calendar's and a context connector's alike (RFC 6749,
 * RFC 7636), kept here because adapters may not import each other: the address the browser goes
 * to, a token request with its refusals told apart, and the claims of the ID token the token
 * endpoint answered over TLS, which is therefore not checked again.
 */
export function authorizationUrl(endpoint: string, fields: Record<string, string | undefined>) {
  const url = new URL(endpoint);
  for (const [key, value] of Object.entries(fields))
    if (value !== undefined) url.searchParams.set(key, value);
  return url.toString();
}

/**
 * A token request: `code` (an authorization code, refused as `invalid_input` when the provider will
 * not take it) or `refresh` (a refresh token, refused as `access_revoked`, since the grant ended).
 */
export async function tokenGrant(
  url: string,
  fields: Record<string, string>,
  who: string,
  grant: "code" | "refresh",
): Promise<JsonObject> {
  const client = vendorClient({
    who,
    timeoutMs: 10_000,
    refusal: (answered) => {
      if (answered.status === 400 && answered.text().includes("invalid_grant"))
        return grant === "code" ? "invalid_input" : "access_revoked";
      return answered.status === 429 ? "rate_limited" : "provider_error";
    },
  });
  const answered = await client.ok(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  });
  return answered.json();
}

/** The claims of a JWT read without checking it, as `tokenGrant` received it over TLS. */
export function idTokenClaims(token: unknown): JsonObject {
  const payload = typeof token === "string" ? token.split(".")[1] : undefined;
  if (!payload) return {};
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return isJsonObject(claims) ? claims : {};
  } catch {
    return {};
  }
}

/** A read of a calendar's events that the grant no longer allows is `access_revoked`. */
export const calendarRefusal = ({ status }: Answered): PortErrorCode =>
  status === 401 || status === 403 ? "access_revoked" : "provider_error";
