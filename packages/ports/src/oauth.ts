import { PortError } from "./errors.ts";
import { boundedFetch } from "./fetch.ts";
import { isJsonObject, type JsonObject } from "./json.ts";

/**
 * The authorization code flow with PKCE every calendar adapter signs a person in with (RFC 6749,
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
  const answered: unknown = JSON.parse(
    await boundedFetch(
      url,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(fields),
      },
      {
        who,
        timeoutMs: 10_000,
        refusal: ({ status, body }) => {
          const said = `The ${who} answered ${status}.`;
          if (status === 400 && body.includes("invalid_grant"))
            return new PortError(grant === "code" ? "invalid_input" : "access_revoked", said);
          if (status === 429) return new PortError("rate_limited", said);
          return new PortError("provider_error", said);
        },
      },
    ),
  );
  if (!isJsonObject(answered))
    throw new PortError("provider_error", `The ${who} answered no token.`);
  return answered;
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
export const calendarRefusal =
  (who: string) =>
  ({ status }: { status: number }) =>
    new PortError(
      status === 401 || status === 403 ? "access_revoked" : "provider_error",
      `${who} answered ${status}.`,
    );
