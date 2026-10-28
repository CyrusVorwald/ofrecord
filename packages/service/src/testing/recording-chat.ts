import {
  type ChatAccess,
  type ChatCard,
  type ChatConversation,
  type ChatInbound,
  type ChatMessageRef,
  type ChatOAuth,
  type ChatPlatform,
  type ChatPort,
  type ChatUnfurl,
  PortError,
} from "@ofrecord/ports";

/** One post and its rewrites. */
interface Sent {
  to: ChatConversation;
  messageId: string;
  /** Each version of the card, the post first. */
  cards: ChatCard[];
  /** What each version was sent with. */
  access: (ChatAccess | undefined)[];
}

export type RecordingChat = ChatPort & {
  sent: Sent[];
  refusals: { userId: string; error: PortError }[];
  tried: { userId: string; conversation?: ChatConversation; access?: ChatAccess }[];
  /** Refusals queued for the next rewrites, in order. */
  updateRefusals: PortError[];
  /** Each link preview delivered, in order: where it went, what it said, and with what access. */
  unfurled: { at: Record<string, string>; answer: ChatUnfurl; access?: ChatAccess }[];
  /** Refusals queued for the next send of any kind, a post or a rewrite, in order. */
  nextRefusals: PortError[];
  /** Every card received, posts and rewrites alike, in order. */
  cards: ChatCard[];
};

/**
 * A chat port that records what the core asks it to send (ADR 0014), for the chat core's tests: each
 * copy posted and every rewrite of it, where each post was asked to go and with what access, and
 * refusals a test queues for a person. A request's body is the inbound itself, as JSON. A Slack
 * one also takes an OAuth stand-in, so a test can add a workspace and sign a person in.
 */
export function recordingChat(platform: ChatPlatform = "teams", oauth?: ChatOAuth): RecordingChat {
  const sent: Sent[] = [];
  /** What the next posts to a person are refused with, in order, before any is sent. */
  const refusals: { userId: string; error: PortError }[] = [];
  const updateRefusals: PortError[] = [];
  const nextRefusals: PortError[] = [];
  const cards: ChatCard[] = [];
  /** Where each post was asked to go: the person, and the conversation when one was known. */
  const tried: { userId: string; conversation?: ChatConversation; access?: ChatAccess }[] = [];
  let n = 0;
  const unfurled: RecordingChat["unfurled"] = [];
  return {
    platform,
    inbound: true,
    ...(oauth ? { oauth } : {}),
    sent,
    refusals,
    tried,
    updateRefusals,
    unfurled,
    unfurl: (link, answer, access) => ({
      status: 200,
      body: "",
      reply: async () => {
        unfurled.push({ at: link.at, answer, ...(access ? { access } : {}) });
      },
    }),
    nextRefusals,
    cards,
    async receive({ body }) {
      return JSON.parse(body) as ChatInbound;
    },
    answer: (card) => ({ status: 200, body: card }),
    async post(to, card) {
      tried.push({
        userId: to.user.userId,
        ...(to.conversation ? { conversation: to.conversation } : {}),
        ...(to.access ? { access: to.access } : {}),
      });
      const next = nextRefusals.shift();
      if (next) throw next;
      const refusal = refusals.findIndex((r) => r.userId === to.user.userId);
      if (refusal >= 0) throw refusals.splice(refusal, 1)[0]?.error;
      const conversation = to.conversation ?? {
        serviceUrl:
          platform === "slack"
            ? "https://slack.example.test/api/"
            : "https://smba.example.test/teams/",
        conversationId: platform === "slack" ? `D${to.user.userId}` : `a:${to.user.userId}`,
      };
      const messageId = `m${++n}`;
      sent.push({ to: conversation, messageId, cards: [card], access: [to.access] });
      cards.push(card);
      return { ...conversation, messageId };
    },
    async update(at: ChatMessageRef, card, access) {
      const refused = nextRefusals.shift() ?? updateRefusals.shift();
      if (refused) throw refused;
      const found = sent.find((s) => s.messageId === at.messageId);
      // A message the platform no longer has is gone, as Teams and Slack answer it.
      if (!found) throw new PortError("gone", `There is no message ${at.messageId}.`);
      found.cards.push(card);
      found.access.push(access);
      cards.push(card);
    },
  };
}
