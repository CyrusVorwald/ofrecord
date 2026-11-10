import { z } from "zod";
import { McpChannel } from "../history.ts";
import { answeredInstant, rowId } from "../inputs.ts";
import { page, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";

/**
 * The Organization's list of OAuth clients (ADR 0013, section 9, Clients; docs/api-surface.md,
 * MCP): an MCP client, or an OAuth client acting as a Member over REST, gets a token only once an
 * administrator allowed it here, and revoking it ends every token it holds at once.
 */
const oauthClientAccess = ["read", "write"] as const;
/** How the client names itself: a metadata document at its https address, or a registration. */
const oauthClientKinds = ["metadata_document", "registered"] as const;

const OAuthClientRow = z
  .object({
    id: z.string(),
    /** The client id it signs in with: its metadata document's address, or its registration. */
    client_id: z.string(),
    kind: z.enum(oauthClientKinds),
    name: z.string(),
    /** The channel its calls are recorded on, `mcp:<slug>`. */
    channel: McpChannel,
    /** Where the sign-in may send the person back to: the only places a code can reach. */
    redirect_uris: z.array(z.string()),
    /** `read` lets it only read; `write` lets it write as the person, under the draft rules. */
    access: z.enum(oauthClientAccess),
    /** The API version its REST calls are served at when they name none (ADR 0015, section 4). */
    api_version: z.string(),
    allowed_by_actor_id: z.string(),
    created_at: answeredInstant,
    revoked_at: answeredInstant.nullable(),
  })
  .meta({ id: "OAuthClient" });

export const listOauthClients = contract({
  name: "list-oauth-clients",
  group: "organization",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/oauth-clients",
  input: z.strictObject(pageInput),
  output: page(OAuthClientRow),
  permissions: [],
  description:
    "The MCP and OAuth clients the organization allowed, newest first, revoked ones included. A client not on the list cannot sign anyone in.",
});

export const allowOauthClient = contract({
  name: "allow-oauth-client",
  group: "organization",
  kind: "write",
  tier: 2,
  sensitive: ["access"],
  method: "POST",
  path: "/oauth-clients",
  status: 201,
  input: z.strictObject({
    /** The client id a member was shown when the sign-in was refused, or a metadata document's https address. */
    client_id: z.string().min(1).max(4096),
    access: z.enum(oauthClientAccess).optional(),
  }),
  output: OAuthClientRow,
  permissions: ["org.manage"],
  archived: "allowed",
  confirmation:
    "Allow this client to connect. Each member who connects it acts through it as themselves.",
  unavailable: true,
  description:
    "Allows an MCP or OAuth client to connect for the organization's members. A client id that is an https address is read from its metadata document there; any other is a registration OfRecord issued. `access` is `write` when absent; `read` lets the client only read. Allowing a client already allowed is refused.",
});

export const revokeOauthClient = contract({
  name: "revoke-oauth-client",
  group: "organization",
  kind: "write",
  tier: 2,
  sensitive: ["access"],
  idempotent: true,
  destructive: true,
  method: "POST",
  path: "/oauth-clients/{oauth_client_id}/revoke",
  input: z.strictObject({ oauth_client_id: rowId }),
  output: OAuthClientRow,
  permissions: ["org.manage"],
  archived: "allowed",
  confirmation:
    "Revoke this client. Every member connected through it is signed out of it at once.",
  description:
    "Revokes an allowed client: every token it holds stops working at once, and it cannot sign anyone in until it is allowed again. Revoking one already revoked changes nothing.",
});

/** One of the caller's own connections: an allowed client they signed in to, and how it acts. */
const ConnectionRow = z
  .object({
    oauth_client_id: z.string(),
    name: z.string(),
    /** The channel its calls are recorded on, `mcp:<slug>`. */
    channel: McpChannel,
    /** `write` to act as the caller under the draft rules, or `read` to only read, as an allowed client's. */
    access: z.enum(oauthClientAccess),
    /** When the caller first connected it. */
    connected_at: answeredInstant,
    /** When it last renewed its tokens, which it does at least hourly while in use. */
    last_used_at: answeredInstant,
  })
  .meta({ id: "Connection" });

export const listConnections = contract({
  name: "list-connections",
  group: "organization",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/connections",
  input: z.strictObject(pageInput),
  output: page(ConnectionRow),
  permissions: [],
  description:
    "The MCP and OAuth clients the caller connected in this organization and has not disconnected, most recently used first, as GitHub lists a person's authorized OAuth apps.",
});

export const disconnectConnection = contract({
  name: "disconnect-connection",
  group: "organization",
  kind: "write",
  tier: 2,
  sensitive: ["access"],
  idempotent: true,
  destructive: true,
  method: "POST",
  path: "/connections/{oauth_client_id}/disconnect",
  input: z.strictObject({ oauth_client_id: rowId }),
  output: z.object({ ended: z.int() }),
  permissions: [],
  archived: "allowed",
  confirmation: "Disconnect this client. It stops acting as you at once.",
  description:
    "Disconnects one client from the caller: every token it holds for them stops working at once, and it must be connected again to act as them. Other members' connections of it are unchanged.",
});

export const oauthContracts = [
  listOauthClients,
  allowOauthClient,
  revokeOauthClient,
  listConnections,
  disconnectConnection,
];
