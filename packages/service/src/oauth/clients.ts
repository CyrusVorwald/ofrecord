import { request } from "node:https";
import { isIP } from "node:net";
import { isReservedAddress, reservedRefusingLookup } from "@ofrecord/ports";
import { z } from "zod";
import { invalid, ServiceError } from "../errors.ts";
import { hostOf } from "../webhooks/destination.ts";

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
  if (url.username || url.password)
    return `${uri} carries a user name or password, which a redirect address may not.`;
  if (url.protocol === "https:") return null;
  if (isLoopbackRedirect(url)) return null;
  return `${uri} must use https, or http on this computer's own address.`;
}

const isLoopback = (host: string) =>
  host === "localhost" || host === "127.0.0.1" || host === "[::1]";

/**
 * Whether a redirect address is on the person's own computer (RFC 8252, section 7.3): plain HTTP
 * to a loopback host. An address that is not one is not.
 */
export function isLoopbackRedirect(uri: string | URL): boolean {
  let url: URL;
  try {
    url = typeof uri === "string" ? new URL(uri) : uri;
  } catch {
    return false;
  }
  return url.protocol === "http:" && isLoopback(url.hostname);
}

/** The redirect URI as a client id keeps it: a loopback address without its port. */
const withoutLoopbackPort = (uri: string): string => {
  const url = new URL(uri);
  if (isLoopbackRedirect(url)) url.port = "";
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
  if (!isLoopbackRedirect(url)) return false;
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

/** Reads a client's metadata document from its address: no redirects, 1 MB, 5 seconds. */
export type MetadataFetcher = (url: string) => Promise<string>;

const DOCUMENT_BYTES = 1024 * 1024;
const DOCUMENT_MS = 5000;
const privateDocument =
  "That client's metadata document is on a private network, which OfRecord does not read.";
const unreadable = "That client's metadata document could not be read. Try again later.";

/**
 * The read itself (MCP specification, Client ID Metadata Documents, security considerations): https
 * only, its name resolved once by the socket's own lookup, which refuses a reserved address, so the
 * connection is made to the address that was checked (no second resolution to rebind); an address
 * written as an IP is checked as written. A redirect, another status, a body over 1 MB, or 5 seconds
 * passing refuses it, each with one sentence that says nothing of the network behind it.
 */
const fetchMetadataDocument: MetadataFetcher = (address) =>
  new Promise((resolve, reject) => {
    const url = new URL(address);
    const host = hostOf(url);
    if (isIP(host) !== 0 && isReservedAddress(host)) return reject(invalid(privateDocument));
    const failed = () => reject(new ServiceError("unavailable", unreadable));
    const req = request(
      url,
      {
        method: "GET",
        headers: { accept: "application/json" },
        lookup: reservedRefusingLookup(privateDocument),
        signal: AbortSignal.timeout(DOCUMENT_MS),
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          return failed();
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > DOCUMENT_BYTES) {
            response.destroy();
            return failed();
          }
          chunks.push(chunk);
        });
        response.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        response.on("error", failed);
      },
    );
    req.on("error", (error: NodeJS.ErrnoException) =>
      error.code === "EADDRNOTAVAIL" ? reject(invalid(privateDocument)) : failed(),
    );
    req.end();
  });

/**
 * What a client id says of itself, read with no request anywhere, as the sign-in reads it before
 * anyone is signed in (docs/security.md: a metadata document is never read at sign-in): a
 * registration's name and redirect URIs, or a metadata document's host alone, its redirect URIs
 * being the ones an administrator's allowing it stored. Null for any other text, and for a document
 * where the deployment reads none.
 */
export type IdentifiedClient =
  | DescribedClient
  | { clientId: string; kind: "metadata_document"; name: string; redirectUris: null };

export function identifyClient(
  clientId: string,
  options: { metadataDocuments: boolean },
): IdentifiedClient | null {
  const issued = registered(clientId);
  if (issued) return issued;
  if (!options.metadataDocuments || !isMetadataDocumentId(clientId)) return null;
  return {
    clientId,
    kind: "metadata_document",
    name: new URL(clientId).hostname,
    redirectUris: null,
  };
}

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
  const body = await (options.fetch ?? fetchMetadataDocument)(clientId);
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
