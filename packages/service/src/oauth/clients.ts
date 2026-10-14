import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { boundedFetch, isPortError } from "@ofrecord/ports";
import { z } from "zod";
import { invalid, ServiceError } from "../errors.ts";

/**
 * How an MCP or OAuth client names itself (ADR 0013, section 9, Clients; docs/api-surface.md, MCP).
 *
 * - **A Client ID Metadata Document**: the client id is an https address whose JSON names the
 *   client, its redirect URIs, and itself as `client_id`. The MCP specification's preferred way
 *   since 2025-11-25; Linear, Granola, and Claude Code use it.
 * - **A registration** (RFC 7591), for clients that cannot publish a document: OfRecord issues a
 *   client id that carries the registration itself, so nothing is stored before an Organization is
 *   known, and the same app with the same redirect URIs always gets the same id, which an
 *   administrator can then allow once. Open registration proves nothing about who registered, here
 *   or at Attio; what binds a client is that a code only ever goes to its redirect URIs.
 */
export interface DescribedClient {
  clientId: string;
  kind: "metadata_document" | "registered";
  name: string;
  redirectUris: string[];
}

const REGISTERED_PREFIX = "ofr_client_";
const MAX_NAME = 120;
const MAX_URIS = 10;

const Registration = z.strictObject({
  n: z.string().min(1).max(MAX_NAME),
  r: z.array(z.string().max(2000)).min(1).max(MAX_URIS),
});

/**
 * A redirect URI a client may name: https anywhere, or http on the loopback address alone (RFC 8252,
 * section 7.3), whose port is left out of the client id and matched as any port.
 */
function redirectProblem(uri: string): string | null {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return `${uri} is not a web address.`;
  }
  if (url.hash) return `${uri} has a fragment, which a redirect address may not.`;
  if (url.protocol === "https:") return null;
  if (url.protocol === "http:" && isLoopback(url.hostname)) return null;
  return `${uri} must use https, or http on this computer's own address.`;
}

const isLoopback = (host: string) =>
  host === "localhost" || host === "127.0.0.1" || host === "[::1]";

/** The redirect URI as a client id keeps it: a loopback address without its port. */
const withoutLoopbackPort = (uri: string): string => {
  const url = new URL(uri);
  if (url.protocol === "http:" && isLoopback(url.hostname)) url.port = "";
  return url.toString();
};

/** Whether `asked` is one of the client's redirect URIs: exactly, or on loopback at any port. */
export function redirectAllowed(registered: readonly string[], asked: string): boolean {
  if (registered.includes(asked)) return true;
  let url: URL;
  try {
    url = new URL(asked);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" || !isLoopback(url.hostname)) return false;
  // `localhost` and `127.0.0.1` are one address to a client (Claude Code moved to 127.0.0.1 for strict servers).
  const forms = ["localhost", "127.0.0.1"].includes(url.hostname)
    ? ["localhost", "127.0.0.1"]
    : [url.hostname];
  return forms.some((host) => {
    const candidate = new URL(url.toString());
    candidate.hostname = host;
    candidate.port = "";
    return registered.includes(candidate.toString());
  });
}

/** Issues the client id of a registration (RFC 7591), or says why it is refused. */
export function register(input: {
  client_name?: unknown;
  redirect_uris?: unknown;
}):
  | { ok: true; client: DescribedClient }
  | { ok: false; error: "invalid_redirect_uri" | "invalid_client_metadata"; message: string } {
  const uris = input.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > MAX_URIS)
    return {
      ok: false,
      error: "invalid_redirect_uri",
      message: `Name 1 to ${MAX_URIS} redirect URIs.`,
    };
  for (const uri of uris) {
    const problem = typeof uri === "string" ? redirectProblem(uri) : "A redirect URI is text.";
    if (problem) return { ok: false, error: "invalid_redirect_uri", message: problem };
  }
  const name = typeof input.client_name === "string" ? input.client_name.trim() : "";
  if (name.length > MAX_NAME)
    return {
      ok: false,
      error: "invalid_client_metadata",
      message: `A client name is at most ${MAX_NAME} characters.`,
    };
  const r = [...new Set((uris as string[]).map(withoutLoopbackPort))].sort();
  const n = name || new URL(r[0] as string).hostname;
  const clientId = `${REGISTERED_PREFIX}${Buffer.from(JSON.stringify({ n, r })).toString("base64url")}`;
  return { ok: true, client: { clientId, kind: "registered", name: n, redirectUris: r } };
}

/** The registration a client id OfRecord issued carries, or null for any other text. */
export function registered(clientId: string): DescribedClient | null {
  if (!clientId.startsWith(REGISTERED_PREFIX)) return null;
  try {
    const decoded = Registration.parse(
      JSON.parse(Buffer.from(clientId.slice(REGISTERED_PREFIX.length), "base64url").toString()),
    );
    if (decoded.r.some((uri) => redirectProblem(uri) !== null)) return null;
    return { clientId, kind: "registered", name: decoded.n, redirectUris: decoded.r };
  } catch {
    return null;
  }
}

const MetadataDocument = z.object({
  client_id: z.string(),
  client_name: z.string().max(MAX_NAME).optional(),
  redirect_uris: z.array(z.string()).min(1).max(MAX_URIS),
});

/** Whether a client id is a metadata document's address (an https URL with a path, per the draft). */
const isMetadataDocumentId = (clientId: string): boolean => {
  try {
    const url = new URL(clientId);
    return url.protocol === "https:" && url.pathname !== "/" && !url.hash;
  } catch {
    return false;
  }
};

/** Refuses an address that resolves to a private, loopback, or reserved network (SSRF). */
async function refusePrivate(host: string): Promise<void> {
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (addresses.some(({ address }) => isPrivateAddress(address)))
    throw invalid("That client's address is on a private network, which OfRecord does not read.");
}

/** Private, loopback, link-local, unique-local, carrier-grade, and unspecified addresses. */
export function isPrivateAddress(address: string): boolean {
  const v4 = address.startsWith("::ffff:") ? address.slice(7) : address;
  if (isIP(v4) === 4) {
    const [a = 0, b = 0] = v4.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }
  const lower = address.toLowerCase();
  return (
    lower === "::" ||
    lower === "::1" ||
    lower.startsWith("fc") ||
    lower.startsWith("fd") ||
    lower.startsWith("fe80")
  );
}

/** Reads a client's metadata document from its address: no redirects, 1 MB, 5 seconds. */
export type MetadataFetcher = (url: string) => Promise<string>;

const fetchMetadataDocument: MetadataFetcher = async (url) => {
  await refusePrivate(new URL(url).hostname);
  return boundedFetch(
    url,
    { headers: { accept: "application/json" } },
    { who: "client's metadata document", timeoutMs: 5000 },
  );
};

/**
 * What a client id names: its registration, read from the id, or its metadata document, read from
 * its address when the deployment reads them. Refuses anything else, and a document that does not
 * name itself.
 */
export async function describeClient(
  clientId: string,
  options: { metadataDocuments: boolean; fetch?: MetadataFetcher },
): Promise<DescribedClient> {
  const issued = registered(clientId);
  if (issued) return issued;
  if (!isMetadataDocumentId(clientId))
    throw invalid(
      "That is not a client id OfRecord knows. Use the one shown when the sign-in was refused, or a metadata document's https address.",
    );
  if (!options.metadataDocuments)
    throw invalid(
      "This deployment does not read client metadata documents. The client must register with OfRecord instead.",
    );
  let body: string;
  try {
    body = await (options.fetch ?? fetchMetadataDocument)(clientId);
  } catch (error) {
    if (isPortError(error)) throw new ServiceError("unavailable", error.message);
    throw error;
  }
  let parsed: z.infer<typeof MetadataDocument>;
  try {
    parsed = MetadataDocument.parse(JSON.parse(body));
  } catch {
    throw invalid("That client's metadata document does not name its redirect addresses.");
  }
  if (parsed.client_id !== clientId)
    throw invalid("That client's metadata document names another client id.");
  const problem = parsed.redirect_uris.map(redirectProblem).find((p) => p !== null);
  if (problem) throw invalid(problem);
  return {
    clientId,
    kind: "metadata_document",
    name: parsed.client_name?.trim() || new URL(clientId).hostname,
    redirectUris: parsed.redirect_uris.map(withoutLoopbackPort),
  };
}
