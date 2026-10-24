/**
 * Approval cards in a chat platform (ADR 0014, section 4): OfRecord's own thin port, one adapter per
 * platform, selected by the profile. The adapter verifies every inbound request by the platform's
 * signature or token before its body is read, and draws OfRecord's card in the platform's format.
 * The core owns the card's content, the chat identity, retry safety, and the decision.
 */

/** The platforms a card is drawn on; the list in `@ofrecord/schemas` equals it. */
export type ChatPlatform = "teams" | "slack";

/** A person as the platform names them, from a verified request. */
export interface ChatUser {
  /**
   * The organization's directory in the platform: for Teams, the Entra tenant id; for Slack, the
   * Enterprise organization's id for an org-wide install, else the workspace's (team) id.
   */
  tenantId: string;
  /** The person in that directory: for Teams, the Entra object id; for Slack, the user id. */
  userId: string;
  /** The platform's id for the person in this app alone, when known: Teams' `29:` id. */
  appUserId?: string;
  /** The name the platform shows, for a person confirming whose account they connect. */
  name?: string;
}

/** One person's conversation with the app, where a card is sent and kept. */
export interface ChatConversation {
  /**
   * The platform's endpoint for it: Teams' `serviceUrl`, taken from a verified request only; for
   * Slack, the Web API's root the profile names.
   */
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
      /**
       * Where the answer to this press goes when the platform takes it out of band, within its
       * deadline: Slack's `response_url`. Absent where the HTTP answer carries the card (Teams).
       */
      replyUrl?: string;
    }
  /** The person added the app, or opened a conversation with it. */
  | { kind: "installed"; user: ChatUser; conversation: ChatConversation }
  /**
   * The person pasted or sent addresses on the app's domain, which the platform asks the app to
   * preview (wave 7, CMP-7: Slack's `link_shared`, Teams' `composeExtension/queryLink`). `at` is the
   * platform's reference to the message, opaque to the core, which `unfurl` takes back; `later`
   * where the platform takes the previews out of band (Slack's `chat.unfurl`), so the HTTP answer
   * goes first, inside its deadline.
   */
  | {
      kind: "link";
      urls: string[];
      user: ChatUser;
      at: Record<string, string>;
      later?: true;
      /**
       * Where the link was posted, when the platform says it is a conversation of the workspace's
       * own people alone and its poster can be asked privately there (Slack: a posted message in a
       * channel not shared with another organization). Absent where that is unknown, so a detailed
       * preview is never offered (wave 7, review B1, S2).
       */
      posted?: { conversationId: string; messageId: string };
    }
  /** The platform checking the endpoint is the app's (Slack's `url_verification`): `answer` goes back as the body. */
  | { kind: "handshake"; answer: unknown }
  /** Anything else the platform sends, answered with nothing. */
  | { kind: "ignored" };

/**
 * What a pasted link is answered with: a preview of each address the person may see, or, for an
 * account not connected, one private offer to connect, at `url`, saying `text`.
 */
export type ChatUnfurl =
  | {
      previews: { url: string; card: ChatCard }[];
      /** A private message to the poster alone, where it was `posted`: GitHub's "show it to everyone?". */
      offer?: ChatCard;
    }
  | { connect: { url: string; text: string } };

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
  | { kind: "open"; label: string; url: string }
  /**
   * A button that answers a question OfRecord asked, recording no decision: `data` comes back with
   * the press as an action with verb `choose` (wave 7: Show a link's detail, or Not now).
   */
  | { kind: "choose"; label: string; data: Record<string, string>; primary?: boolean };

/**
 * OfRecord's card, the same for every platform. `summary` is what a phone notification and a
 * screen reader read: what it is and what it asks. `status` says where the decision stands; a card
 * with `refresh` asks the platform to fetch it again when it is shown, so each person sees the
 * current version.
 */
export interface ChatCard {
  summary: string;
  /**
   * Shown only to the person who pressed, beside the card rather than in its place, where the
   * platform can (Slack's ephemeral message): an offer to connect never takes the card's place.
   * Teams answers in place, as it has no other way.
   */
  aside?: boolean;
  eyebrow?: string;
  title: string;
  subtitle?: string;
  blocks: ChatBlock[];
  status?: { text: string; tone: "default" | "good" | "attention" };
  actions: ChatAction[];
  refresh?: Record<string, string>;
}

/**
 * An inbound request as the API received it: its headers, named in lower case, and the body as
 * sent, byte for byte, since a signature covers the raw body.
 */
export interface ChatRequest {
  headers: Record<string, string | undefined>;
  body: string;
}

/**
 * What a call to the platform acts with, where the platform keeps one per workspace rather than one
 * per deployment: Slack's bot token for the workspace the card goes to. Teams needs none.
 */
export interface ChatAccess {
  token: string;
}

/** The answer to a request, and for a platform that takes the card out of band, that delivery. */
export interface ChatAnswer {
  status: number;
  body: unknown;
  /**
   * Sends the card where the press said answers go (`replyUrl`), after the HTTP answer, so the
   * platform's deadline is never spent on it. It never throws: a failed delivery is said in `log`,
   * and the copy is rewritten all the same once the decision settles.
   */
  reply?: (log: (message: string) => void) => Promise<void>;
}

/** A workspace the app was added to, as the platform's OAuth answer names it. */
export interface ChatWorkspaceGrant {
  /** As `ChatUser.tenantId`: the Enterprise organization for an org-wide install or a workspace in one, else the workspace. */
  tenantId: string;
  /** The workspace, absent for an org-wide install. */
  teamId?: string;
  enterpriseId?: string;
  /** The workspace's or organization's name, as the platform shows it. */
  name: string;
  /** What the token may do, as the platform granted it. */
  scopes: string[];
  token: string;
}

/**
 * The platform's own sign-in, where a workspace is added by OAuth and a person may sign in with
 * the platform (Slack: "Add to Slack" by OAuth v2, and "Sign in with Slack" by OpenID Connect).
 * Each answer comes from the platform over TLS, by a code the browser carried back.
 */
export interface ChatOAuth {
  /** Where to send a browser to add the app (`install`), or to sign in with the platform. */
  authorizeUrl(
    kind: "install" | "sign-in",
    input: { state: string; redirectUri: string; nonce: string },
  ): string;
  /** Exchanges an install's code for the workspace and its token. */
  install(input: { code: string; redirectUri: string }): Promise<ChatWorkspaceGrant>;
  /**
   * Exchanges a sign-in's code for the person it signed in, with the workspace they signed in from
   * where it differs from the tenant (a workspace in an Enterprise organization).
   */
  signIn(input: {
    code: string;
    redirectUri: string;
    nonce: string;
  }): Promise<ChatUser & { teamId?: string }>;
  /** Ends a workspace's token at the platform, so nothing can use it again. */
  revoke(access: ChatAccess): Promise<void>;
}

/**
 * OfRecord's own tab inside the platform (Teams): the platform's single sign-on token for it,
 * verified, names the person, whom OfRecord matches by the claims stored at sign-in.
 */
export interface ChatTab {
  /** Refuses with `invalid_token` a token that is not the platform's for this app and tenant. */
  signIn(token: string): Promise<ChatUser>;
}

export interface ChatPort {
  readonly platform: ChatPlatform;
  /** The platform's tab for OfRecord, where it has one (Teams). */
  readonly tab?: ChatTab;
  /** The platform's OAuth, where it has one (Slack); Teams' app is registered by its administrator. */
  readonly oauth?: ChatOAuth;
  /**
   * Whether the platform posts anything to OfRecord. A notify-only adapter (Teams in a boundary
   * with no inbound path: Graph activity feed notifications that open OfRecord's tab) refuses every
   * request with `invalid_token` and draws no decision button.
   */
  readonly inbound: boolean;
  /**
   * Where a person adds OfRecord's app on the platform, its deep link (Teams' `/l/app/{id}` in the
   * profile's cloud; wave 7, SA-5), where the platform has one.
   */
  readonly appUrl?: string;
  /**
   * Verifies the request and reads it. Refuses with `invalid_token` when the token or signature is
   * missing, forged, expired, for another app or issuer, or names another endpoint than the body
   * does, and with `invalid_input` when a verified body is not one the platform sends.
   */
  receive(request: ChatRequest): Promise<ChatInbound>;
  /**
   * The answer to a request: for an action, the card it shows from now on, in the HTTP answer
   * (Teams) or through the action's `replyUrl` (Slack, which `reply` sends).
   */
  answer(card: ChatCard, to?: Extract<ChatInbound, { kind: "action" }>): ChatAnswer;
  /**
   * Sends a card to one person, in their conversation with the app, opened first when none is
   * known. Refuses with `gone` when the platform says the conversation or the app is gone for the
   * person (Teams' 403 and 404: not added, blocked, removed; Slack's `channel_not_found`,
   * `account_inactive`), which trying again will not change; `access_revoked` when the access it
   * acted with no longer works (Slack's `token_revoked`, `invalid_auth`); `rate_limited` when
   * it still asks the caller to slow down after one wait it named; otherwise `provider_error` or
   * `timeout`.
   */
  post(
    to: { user: ChatUser; conversation?: ChatConversation; access?: ChatAccess },
    card: ChatCard,
  ): Promise<ChatMessageRef>;
  /** Rewrites a stored copy. Refuses as `post` does. */
  update(at: ChatMessageRef, card: ChatCard, access?: ChatAccess): Promise<void>;
  /**
   * The answer to a pasted link (wave 7, CMP-7), where the platform previews links: in the HTTP
   * answer (Teams), or through `reply` after it (Slack's `chat.unfurl`, with the workspace's
   * `access`), which logs a refusal and never throws, since a preview not shown changes nothing.
   */
  unfurl?(
    link: Extract<ChatInbound, { kind: "link" }>,
    answer: ChatUnfurl,
    access?: ChatAccess,
  ): ChatAnswer;
}

/** The chat adapters a profile selects, by platform; a deployment may serve both. */
export type ChatPorts = Partial<Record<ChatPlatform, ChatPort>>;
