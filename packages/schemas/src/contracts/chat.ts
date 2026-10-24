import { z } from "zod";
import { since } from "../api-versions.ts";
import { rowId } from "../inputs.ts";
import { chatIdentityBases, chatPlatforms } from "../lists.ts";
import { contract } from "../registry.ts";

/**
 * A person's chat identity (ADR 0014, section 4; docs/api-surface.md, Approval cards): their Teams
 * or Slack account, connected once through OfRecord's sign-in (`connected`), or matched by the
 * Entra tenant the Organization signs in with (`entra_same_tenant`). Only its owner reads it here.
 */
export const ChatIdentityRow = z
  .object({
    id: z.string(),
    platform: z.enum(chatPlatforms),
    /**
     * The organization's directory in the platform: an Entra tenant id, or Slack's Enterprise
     * organization or workspace id.
     */
    tenant_id: z.string(),
    /** The name the platform showed for the account when it was last heard from. */
    display_name: z.string().nullable(),
    basis: z.enum(chatIdentityBases),
    created_at: z.string(),
  })
  .meta({ id: "ChatIdentity" });
export type ChatIdentityRow = z.infer<typeof ChatIdentityRow>;

export const listChatIdentities = contract({
  name: "list-chat-identities",
  group: "chat",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/chat-identities",
  input: z.strictObject({}),
  output: z.object({
    /** Whether this deployment draws approval cards in Teams. */
    teams: z.boolean(),
    /**
     * Whether OfRecord opens inside Teams as a tab, with notices in Teams' activity feed: a
     * boundary deployment Teams cannot reach, so decisions are made in OfRecord, never on a card.
     */
    teams_tab: z.boolean(),
    /** Whether approval cards reach the caller's organization in Slack: the deployment draws them and the organization added a workspace. */
    slack: z.boolean(),
    items: z.array(ChatIdentityRow),
  }),
  permissions: [],
  description:
    "The caller's own chat accounts that approval cards reach, oldest first; whether this deployment draws approval cards in Teams or opens OfRecord as a tab there; and whether the caller's organization added OfRecord to a Slack workspace.",
});

export const connectChatIdentity = contract({
  name: "connect-chat-identity",
  group: "chat",
  kind: "write",
  tier: 2,
  sensitive: ["access"],
  method: "POST",
  path: "/chat-identities",
  status: 201,
  input: z.strictObject({
    /**
     * The sealed token from a Connect button on a Teams or Slack card, or from signing in with
     * Slack, which works once, for 10 minutes.
     */
    token: z.string().min(1).max(4096),
    /**
     * The six-digit code OfRecord posted to the Teams account, where the token's page asked for it:
     * the account's own proof that the person connecting it holds it.
     */
    code: z
      .string()
      .regex(/^\d{3} ?\d{3}$/)
      .optional(),
  }),
  output: ChatIdentityRow,
  permissions: [],
  // A person's own chat account changes no record.
  archived: "allowed",
  confirmation: "Connect this account. It can then decide as you on approval cards.",
  description:
    "Connects the Teams or Slack account a Connect button or a sign-in with Slack named to the caller, so approval cards reach them there and a press on one decides as them, as an emailed link does. The token works once, within 10 minutes, and only once the platform proved the account to the caller: Sign in with Slack returned the same account, or the code OfRecord posted to the Teams account is given back as `code`. A token straight from a chat card is refused until its page confirms it. An account another member holds is refused, and so is a Slack account of a workspace the organization has not added.",
});

export const disconnectChatIdentity = contract({
  name: "disconnect-chat-identity",
  group: "chat",
  kind: "write",
  tier: 1,
  method: "DELETE",
  path: "/chat-identities/{chat_identity_id}",
  input: z.strictObject({ chat_identity_id: rowId }),
  output: z.object({ id: z.string(), disconnected: z.literal(true) }),
  permissions: [],
  archived: "allowed",
  description:
    "Disconnects one of the caller's chat accounts: no card reaches it again, and a press on a card already sent is refused. Connecting it again later is allowed.",
});

/**
 * A chat workspace the organization added OfRecord to (ADR 0014; docs/api-surface.md, Approval
 * cards): Slack's "Add to Slack". Its token is never read out.
 */
export const ChatWorkspaceRow = z
  .object({
    id: z.string(),
    platform: z.enum(chatPlatforms),
    /** The Enterprise organization's id for an org-wide install or a workspace in one, else the workspace's. */
    tenant_id: z.string(),
    /** The workspace or organization's name, as the platform showed it when added. */
    name: z.string(),
    created_at: z.string(),
    /** Who added it, by name, as Linear's integration says "Enabled by" (wave 7). */
    added_by: since(z.string().nullable(), "2026-10-21"),
    /**
     * Whether it was added before the app asked to preview case links (`links:read` and
     * `links:write`), so an administrator adds it again to grant them; its members stay connected.
     */
    needs_update: since(z.boolean(), "2026-10-21"),
  })
  .meta({ id: "ChatWorkspace" });
export type ChatWorkspaceRow = z.infer<typeof ChatWorkspaceRow>;

export const listChatWorkspaces = contract({
  name: "list-chat-workspaces",
  group: "organization",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/chat-workspaces",
  input: z.strictObject({}),
  output: z.object({
    /** Whether this deployment draws approval cards in Slack, so a workspace can be added. */
    slack: z.boolean(),
    items: z.array(ChatWorkspaceRow),
  }),
  permissions: ["org.manage"],
  description:
    "The Slack workspaces the organization added OfRecord to, oldest first, and whether this deployment draws approval cards in Slack.",
});

export const addChatWorkspace = contract({
  name: "add-chat-workspace",
  group: "organization",
  kind: "write",
  tier: 2,
  sensitive: ["access"],
  method: "POST",
  path: "/chat-workspaces",
  status: 201,
  input: z.strictObject({
    platform: z.enum(["slack"]),
    /** The code Slack's Add to Slack page sent back, which works once. */
    code: z.string().min(1).max(512),
    /** The sealed state OfRecord sent with the browser to that page, which names the caller and works for 10 minutes. */
    state: z.string().min(1).max(4096),
  }),
  output: ChatWorkspaceRow,
  permissions: ["org.manage"],
  archived: "allowed",
  unavailable: true,
  confirmation:
    "Add OfRecord to this Slack workspace. Its members can then connect their accounts and approve from Slack.",
  description:
    "Adds OfRecord to the Slack workspace an Add to Slack sign-in chose, from the code Slack sent back and the state OfRecord sent with it, which must name the caller. Its members can then connect their Slack accounts. Adding a workspace already added replaces its token.",
});

export const removeChatWorkspace = contract({
  name: "remove-chat-workspace",
  group: "organization",
  kind: "write",
  tier: 2,
  sensitive: ["access"],
  idempotent: true,
  destructive: true,
  method: "DELETE",
  path: "/chat-workspaces/{chat_workspace_id}",
  input: z.strictObject({ chat_workspace_id: rowId }),
  output: z.object({ id: z.string(), removed: z.literal(true) }),
  permissions: ["org.manage"],
  archived: "allowed",
  confirmation:
    "Remove OfRecord from this Slack workspace. Approval cards stop reaching anyone in it, and cards already sent stop working.",
  description:
    "Removes OfRecord from a Slack workspace: its token is ended at Slack, no card reaches its members again, and a press on a card already sent is refused. Its members' connected accounts are disconnected. Adding it again later is allowed.",
});

export const chatContracts = [
  listChatIdentities,
  connectChatIdentity,
  disconnectChatIdentity,
  listChatWorkspaces,
  addChatWorkspace,
  removeChatWorkspace,
];
