import { z } from "zod";
import { rowId } from "../inputs.ts";
import { chatIdentityBases, chatPlatforms } from "../lists.ts";
import { contract } from "../registry.ts";

/**
 * A person's chat identity (ADR 0014, section 4; docs/api-surface.md, Approval cards): their Teams
 * account, connected once through OfRecord's sign-in (`connected`), or matched by the Entra tenant
 * the Organization signs in with (`entra_same_tenant`). Only its owner reads it here.
 */
export const ChatIdentityRow = z
  .object({
    id: z.string(),
    platform: z.enum(chatPlatforms),
    /** The organization's directory in the platform: an Entra tenant id. */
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
    items: z.array(ChatIdentityRow),
  }),
  permissions: [],
  description:
    "The caller's own chat accounts that approval cards reach, oldest first, and whether this deployment draws approval cards in Teams.",
});

export const connectChatIdentity = contract({
  name: "connect-chat-identity",
  group: "chat",
  kind: "write",
  tier: 2,
  assistant: "draft",
  method: "POST",
  path: "/chat-identities",
  status: 201,
  input: z.strictObject({
    /** The sealed token from the Connect button on a Teams card, which works once, for 10 minutes. */
    token: z.string().min(1).max(4096),
  }),
  output: ChatIdentityRow,
  permissions: [],
  // A person's own chat account changes no record.
  archived: "allowed",
  confirmation: "Connect this Teams account. It can then decide as you on approval cards.",
  description:
    "Connects the Teams account a Connect button named to the caller, so approval cards reach them there and a press on one decides as them, as an emailed link does. The token works once, within 10 minutes. An account another member holds is refused.",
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

export const chatContracts = [listChatIdentities, connectChatIdentity, disconnectChatIdentity];
