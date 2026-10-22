import { describe, expect, it } from "vitest";
import type { DeliveryFailure, EmailPort, OutboundEmail } from "../email.ts";
import { isPortError } from "../errors.ts";

/**
 * What the email contract runs against: the adapter; a message its provider refuses at once (each
 * adapter refuses at least the simulated failures' domains, as its stand-in or the provider does);
 * and, for an adapter with `deliveryReports`, the requests its provider would post: a genuine one
 * about a message sent, the same altered after it was signed or proven, one that does not parse,
 * and one that names no failure.
 */
export interface EmailFixture {
  port: EmailPort;
  refused: { message: OutboundEmail; failure: DeliveryFailure };
  reports?: {
    genuine(input: {
      providerMessageId: string;
      reference: string;
      failure: DeliveryFailure;
    }): Request;
    forged(input: {
      providerMessageId: string;
      reference: string;
      failure: DeliveryFailure;
    }): Request;
    malformed(): Request;
    ignored(input: { providerMessageId: string; reference: string }): Request;
  };
}

const message: OutboundEmail = {
  to: [{ address: "rowan@example.com", name: "Rowan Reviewer" }],
  subject: "Approval is waiting on you",
  text: "Approval is waiting on you.",
  html: "<p>Approval is waiting on you.</p>",
  headers: { "Message-ID": "<n.1@ofrecord.test>" },
  reference: "0190a000-0000-7000-8000-000000000001:0190a000-0000-7000-8000-000000000002",
};

const reportsOf = (f: EmailFixture) => {
  if (!f.reports) throw new Error("An adapter with delivery reports gives the reports' requests.");
  return f.reports;
};

/**
 * Behaviour every email adapter must show (docs/deployment-profiles.md, Email). `{ reports: true }`
 * for an adapter with the optional `deliveryReports` (ADR 0006, section 7) runs its cases.
 */
export function emailContract(
  name: string,
  make: () => EmailFixture | Promise<EmailFixture>,
  { reports: hasReports = false }: { reports?: boolean } = {},
) {
  describe(`${name} email contract`, () => {
    it("sends a message and answers the provider's id for it, with delivery reports only when run with them", async () => {
      const { port } = await make();
      expect(port.deliveryReports !== undefined).toBe(hasReports);
      const sent = await port.send(message);
      expect(sent).toEqual({ providerMessageId: expect.any(String) });
      expect("providerMessageId" in sent && sent.providerMessageId.length).toBeGreaterThan(0);
    });

    it("refuses a message to no one with provider_error", async () => {
      const { port } = await make();
      await expect(port.send({ ...message, to: [] })).rejects.toSatisfy((e) =>
        isPortError(e, "provider_error"),
      );
    });

    it("answers a refusal at send as its named failure, never as an error to retry", async () => {
      const { port, refused } = await make();
      expect(await port.send(refused.message)).toEqual({
        refused: refused.failure,
        permanent: expect.any(Boolean),
        said: expect.any(String),
      });
    });

    if (!hasReports) return;

    it("reads each named failure a genuine report gives, with its reference, and nothing from another kind", async () => {
      const f = await make();
      const { port } = f;
      const reports = reportsOf(f);
      const sent = await port.send(message);
      const providerMessageId = "providerMessageId" in sent ? sent.providerMessageId : "";
      const reference = message.reference as string;
      for (const failure of ["bounced", "blocked", "complained"] as const) {
        const read = await port.deliveryReports?.read(
          reports.genuine({ providerMessageId, reference, failure }),
        );
        expect(read).toEqual([
          {
            reference,
            providerMessageId,
            failure,
            // Each report says whether the address is gone for good (P-D2).
            permanent: expect.any(Boolean),
            said: expect.any(String),
            at: expect.any(Date),
          },
        ]);
      }
      expect(
        await port.deliveryReports?.read(reports.ignored({ providerMessageId, reference })),
      ).toEqual([]);
    });

    it("refuses a report altered after the provider sent it, and one that does not parse", async () => {
      const f = await make();
      const { port } = f;
      const reports = reportsOf(f);
      const input = {
        providerMessageId: "m-1",
        reference: message.reference as string,
        failure: "bounced" as const,
      };
      await expect(port.deliveryReports?.read(reports.forged(input))).rejects.toSatisfy((e) =>
        isPortError(e, "unauthorized"),
      );
      await expect(port.deliveryReports?.read(reports.malformed())).rejects.toSatisfy((e) =>
        isPortError(e, "invalid_input"),
      );
    });
  });
}
