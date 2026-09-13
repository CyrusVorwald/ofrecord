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
  replyTo?: EmailAddress;
  /** Extra headers, such as `Message-ID`, `In-Reply-To`, and `References` for threading per Case. */
  headers?: Record<string, string>;
}

export interface EmailPort {
  /** Refuses with `provider_error`. */
  send(message: OutboundEmail): Promise<{ providerMessageId: string }>;
}
