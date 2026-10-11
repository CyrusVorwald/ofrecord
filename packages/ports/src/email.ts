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
}

export interface EmailPort {
  /** Refuses with `provider_error`. */
  send(message: OutboundEmail): Promise<{ providerMessageId: string }>;
}
