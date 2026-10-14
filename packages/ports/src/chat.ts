/**
 * Approval cards in a chat platform (ADR 0014, section 4): OfRecord's own thin port, one adapter per
 * platform, selected by the profile. The adapter verifies every inbound request by the platform's
 * signature or token before its body is read, and draws OfRecord's card in the platform's format.
 * The core owns the card's content, the chat identity, retry safety, and the decision.
 */

/** A person as the platform names them, from a verified request. */
export interface ChatUser {
  /** The organization's directory in the platform: for Teams, the Entra tenant id. */
  tenantId: string;
  /** The person in that directory: for Teams, the Entra object id, the same for every app. */
  userId: string;
  /** The platform's id for the person in this app alone, when known: Teams' `29:` id. */
  appUserId?: string;
  /** The name the platform shows, for a person confirming whose account they connect. */
  name?: string;
}

/** One person's conversation with the app, where a card is sent and kept. */
export interface ChatConversation {
  /** The platform's endpoint for it, Teams' `serviceUrl`, taken from a verified request only. */
  serviceUrl: string;
  conversationId: string;
}

/** A stored copy of a card: its conversation and the message the platform gave it. */
export interface ChatMessageRef extends ChatConversation {
  messageId: string;
}

/** What a verified request asks, typed; the platform's own shape stays in the adapter. */
export type ChatInbound =
  | {
      /**
       * A button on a card, or the platform asking for a card's current version (verb
       * `refresh`). `interactionId` is the platform's id for this press: a retry carries the same.
       */
      kind: "action";
      interactionId: string;
      verb: string;
      /** What the card put on the button; not trusted beyond naming what the core then checks. */
      data: Record<string, unknown>;
      user: ChatUser;
      conversation: ChatConversation;
      /** The message the button is on, when the platform says. */
      messageId?: string;
    }
  /** The person added the app, or opened a conversation with it. */
  | { kind: "installed"; user: ChatUser; conversation: ChatConversation }
  /** Anything else the platform sends, answered with nothing. */
  | { kind: "ignored" };

/** A block of the card's body, drawn in order. */
export type ChatBlock =
  | { kind: "heading"; text: string }
  | { kind: "text"; text: string; muted?: boolean }
  | { kind: "facts"; items: { label: string; value: string }[] }
  /** Links out to OfRecord, each with a muted detail line, such as a file's type and size. */
  | { kind: "links"; title?: string; items: { label: string; url: string; detail?: string }[] };

export type ChatAction =
  /**
   * A button that records a decision. `confirmation` is the engine's tier 4 sentence, shown on the
   * card beside the button, and `data` is what the platform sends back when it is pressed.
   */
  | { kind: "decide"; label: string; confirmation: string; data: Record<string, string> }
  /** A button that opens OfRecord, or another page, in the browser. */
  | { kind: "open"; label: string; url: string };

/**
 * OfRecord's card, the same for every platform. `summary` is what a phone notification and a
 * screen reader read: what it is and what it asks. `status` says where the decision stands; a card
 * with `refresh` asks the platform to fetch it again when it is shown, so each person sees the
 * current version.
 */
export interface ChatCard {
  summary: string;
  eyebrow?: string;
  title: string;
  subtitle?: string;
  blocks: ChatBlock[];
  status?: { text: string; tone: "default" | "good" | "attention" };
  actions: ChatAction[];
  refresh?: Record<string, string>;
}

/** An inbound request as the API received it: the authorization header and the body as sent. */
export interface ChatRequest {
  authorization: string | undefined;
  body: string;
}

export interface ChatPort {
  readonly platform: "teams";
  /**
   * Verifies the request and reads it. Refuses with `invalid_token` when the token is missing,
   * forged, expired, for another app or issuer, or names another endpoint than the body does, and
   * with `invalid_input` when a verified body is not one the platform sends.
   */
  receive(request: ChatRequest): Promise<ChatInbound>;
  /** The HTTP answer to an action: the card it shows from now on. */
  answer(card: ChatCard): { status: number; body: unknown };
  /**
   * Sends a card to one person, in their conversation with the app, opened first when none is
   * known. Refuses with `gone` when the platform says the conversation or the app is gone for the
   * person (Teams' 403 and 404: not added, blocked, removed), which trying again will not change;
   * `rate_limited` when it still asks the caller to slow down after one wait it named; otherwise
   * `provider_error` or `timeout`.
   */
  post(
    to: { user: ChatUser; conversation?: ChatConversation },
    card: ChatCard,
  ): Promise<ChatMessageRef>;
  /** Rewrites a stored copy. Refuses as `post` does. */
  update(at: ChatMessageRef, card: ChatCard): Promise<void>;
}
