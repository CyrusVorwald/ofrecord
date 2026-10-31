/** Outbound email. The sender address is adapter configuration; inbound mail is Phase 2. */
export interface EmailAddress {
  address: string;
  name?: string;
}

export interface OutboundEmail {
  to: EmailAddress[];
  subject: string;
  text: string;
  html: string;
  /** Extra headers, such as `Message-ID`, `In-Reply-To`, and `References` for threading per Case. */
  headers?: Record<string, string>;
  /**
   * The sender's display name in place of the configured one, on the configured address: an External
   * Participant's notice comes from "{Organization} via OfRecord" (2). An adapter carries this and
   * `replyTo` both, or the profile that selects it turns participant links off.
   */
  fromName?: string;
  /** Where a reply goes, when not to the sender: a participant's to the Member who invited them (2). */
  replyTo?: EmailAddress;
  /**
   * Opaque to the provider and returned with each report about the message, so a report names what
   * it is about without a lookup by the provider's own id.
   */
  reference?: string;
}

/**
 * How a message failed to reach its person, as DocuSign names its failures: the address does not
 * take mail (`bounced`), the receiving server or the provider refused it (`blocked`), or the
 * person marked it as spam (`complained`). A temporary failure the provider retries is none.
 */
export const deliveryFailures = ["bounced", "blocked", "complained"] as const;
export type DeliveryFailure = (typeof deliveryFailures)[number];

/** What `send` answers: the provider took the message, or refused it at once, which is a report. */
export type SendResult =
  | { providerMessageId: string }
  | {
      refused: DeliveryFailure;
      /** Whether the address itself will not take mail (`DeliveryReport.permanent`). */
      permanent: boolean;
      /** The provider's own words, for the audit log; never shown to a person. */
      said: string;
    };

/** One failure a provider reported after taking a message. */
export interface DeliveryReport {
  /** The message's `reference`; absent when the provider lost it. */
  reference?: string;
  providerMessageId: string;
  failure: DeliveryFailure;
  /**
   * Whether the address itself will not take mail, as SES's suppression list judges it: a hard
   * (Permanent) bounce, an address already suppressed, or a complaint. A soft bounce (a full
   * mailbox, an undetermined reason) or a refusal of this message's content is not: the address may
   * take the next one.
   */
  permanent: boolean;
  /** The provider's own words, for the audit log; never shown to a person. */
  said: string;
  at: Date;
}

export interface EmailPort {
  /** Refuses with `timeout` or `provider_error`. */
  send(message: OutboundEmail): Promise<SendResult>;
  /**
   * The provider's delivery reports, for a provider that posts them to the API: reads one request,
   * after proving it came from the provider, and answers the failures it names, none for a report
   * that is not a failure (a soft bounce, an auto-reply). Refuses `unauthorized` when the request
   * is not the provider's and `invalid_input` when its body does not parse. Absent where the
   * provider reports nothing, or reports at `send` alone.
   */
  deliveryReports?: { read(request: Request): Promise<DeliveryReport[]> };
}

/**
 * The local and test adapters' simulated failures: mail to any address at these domains (RFC 2606's
 * reserved `.test`) fails as named, so a person, a test, or the demo can watch a failure raised
 * (docs/deployment-profiles.md, Email). Each is told when SES tells its own: `refused.ofrecord.test`
 * at send, as SES refuses a message it rejects (`MessageRejected`, this message's and not the
 * address's); the rest later, as SES's mailbox simulator reports a bounce, a complaint, or a
 * suppressed address through SNS after it took the message.
 */
const simulatedFailureDomains: Record<
  string,
  { failure: DeliveryFailure; permanent: boolean; atSend: boolean }
> = {
  "bounce.ofrecord.test": { failure: "bounced", permanent: true, atSend: false },
  "mailboxfull.ofrecord.test": { failure: "bounced", permanent: false, atSend: false },
  "blocked.ofrecord.test": { failure: "blocked", permanent: true, atSend: false },
  "complaint.ofrecord.test": { failure: "complained", permanent: true, atSend: false },
  "refused.ofrecord.test": { failure: "blocked", permanent: false, atSend: true },
};

/** A simulated failure, in the provider's words, and whether it is told at send or reported later. */
interface SimulatedFailure {
  failure: DeliveryFailure;
  permanent: boolean;
  said: string;
  atSend: boolean;
}

/** The failure a simulated domain names for `message`'s first recipient, if any. */
export function simulatedFailure(message: OutboundEmail): SimulatedFailure | undefined {
  const domain = message.to[0]?.address.split("@").pop()?.toLowerCase() ?? "";
  const simulated = simulatedFailureDomains[domain];
  return simulated
    ? {
        ...simulated,
        said: `Simulated: ${domain} is ${simulated.permanent ? "" : "for now "}${simulated.failure}.`,
      }
    : undefined;
}
