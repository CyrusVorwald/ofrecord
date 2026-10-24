import { randomUUID } from "node:crypto";

/**
 * Activities shaped as Teams sends them, for the local fake to deliver (fake.ts). Their shape is
 * the recorded fixtures' (src/fixtures), from Microsoft's documentation and the Teams SDK's models;
 * a test holds the two alike.
 */
export interface FakeUser {
  tenantId: string;
  /** The Entra object id. */
  userId: string;
  /** Teams' `29:` id for the person in this app. */
  appUserId?: string;
  name?: string;
}

interface Where {
  serviceUrl: string;
  appId: string;
  user: FakeUser;
  conversationId: string;
}

const base = (w: Where, type: string) => ({
  type,
  id: `f:${randomUUID()}`,
  timestamp: new Date().toISOString(),
  localTimestamp: new Date().toISOString(),
  serviceUrl: w.serviceUrl,
  channelId: "msteams",
  from: {
    id: w.user.appUserId ?? `29:${w.user.userId}`,
    name: w.user.name ?? "Teams user",
    aadObjectId: w.user.userId,
  },
  conversation: { conversationType: "personal", tenantId: w.user.tenantId, id: w.conversationId },
  recipient: { id: `28:${w.appId}`, name: "OfRecord" },
  channelData: { tenant: { id: w.user.tenantId } },
  locale: "en-US",
});

/** The app added for one person (`installationUpdate`, `add`). */
export const installation = (w: Where) => ({ ...base(w, "installationUpdate"), action: "add" });

/**
 * A Universal Action: a press of `verb` with `data` on the message `replyToId`, or with `refresh`
 * Teams asking for the card's current version.
 */
export const universalAction = (
  w: Where & { verb: string; data: Record<string, unknown>; replyToId?: string; id?: string },
) => ({
  ...base(w, "invoke"),
  ...(w.id ? { id: w.id } : {}),
  name: "adaptiveCard/action",
  ...(w.replyToId ? { replyToId: w.replyToId } : {}),
  value: {
    action: { type: "Action.Execute", id: randomUUID(), verb: w.verb, data: w.data },
    trigger: w.verb === "refresh" ? "automatic" : "manual",
  },
});

/**
 * A pasted address Teams asks the app's messaging extension to preview (wave 7, CMP-7): the
 * invoke `composeExtension/queryLink`, shaped as `fixtures/invoke-query-link.json`.
 */
export const queryLink = (w: Where & { url: string }) => ({
  ...base(w, "invoke"),
  name: "composeExtension/queryLink",
  value: { url: w.url },
});
