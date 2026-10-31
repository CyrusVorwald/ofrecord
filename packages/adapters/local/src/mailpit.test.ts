import { createHmac, randomBytes } from "node:crypto";
import { isPortError } from "@ofrecord/ports";
import { emailContract, requireService } from "@ofrecord/ports/testing";
import { describe, expect, it } from "vitest";
import { mailpitEmail } from "./mailpit.ts";

const url = requireService("MAILPIT_URL");

const SECRET = "test-mail-report-signing";
const HOOK = "http://api.test/hooks/email";
const reports = { to: HOOK, secret: SECRET };
const clock = { now: () => new Date() };

/** A report as the adapter posts it to the hook, signed with `secret` at `at` (unix seconds). */
const reportRequest = (body: string, secret = SECRET, at = Math.floor(Date.now() / 1000)) =>
  new Request(HOOK, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-ofrecord-signature": `v1=${createHmac("sha256", secret)
        .update(`v1:${at}:${body}`)
        .digest("hex")}`,
      "x-ofrecord-timestamp": String(at),
    },
    body,
  });

const reportBody = (input: { providerMessageId: string; reference: string; failure?: string }) =>
  JSON.stringify({
    ...input,
    permanent: true,
    said: "Simulated: bounce.ofrecord.test is bounced.",
    at: "2026-10-31T12:00:00.000Z",
  });

// Mailpit takes every message; the stand-in refuses `refused.ofrecord.test` at send, as SES refuses
// a message it rejects, and reports the other simulated failures later through the API's hook, as
// SES reports its mailbox simulator's through SNS.
emailContract(
  "mailpit",
  () => {
    let n = 0;
    const fake = (async () => Response.json({ ID: `mp-${++n}` })) as typeof fetch;
    return {
      port: mailpitEmail({
        url: "http://mail.test",
        from: { address: "no-reply@ofrecord.local" },
        fetch: fake,
        clock,
        reports,
      }),
      refused: {
        message: {
          to: [{ address: "rowan@refused.ofrecord.test" }],
          subject: "s",
          text: "t",
          html: "<p>h</p>",
        },
        failure: "blocked",
      },
      reports: {
        genuine: (input) => reportRequest(reportBody(input)),
        forged: (input) => {
          const signed = reportRequest(reportBody(input));
          return new Request(signed, { body: reportBody({ ...input, failure: "complained" }) });
        },
        malformed: () => reportRequest("not json"),
        ignored: ({ providerMessageId, reference }) =>
          reportRequest(JSON.stringify({ providerMessageId, reference, delivered: true })),
      },
    };
  },
  { reports: true },
);

describe("mailpit email", () => {
  it("posts the message to the send API and returns the id", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return Response.json({ ID: "abc123" });
    }) as typeof fetch;
    const email = mailpitEmail({
      url: "http://mail.test/",
      from: { address: "no-reply@ofrecord.local", name: "OfRecord" },
      fetch: fake,
      clock,
      reports,
    });
    const result = await email.send({
      to: [{ address: "approver@example.com", name: "Ada" }],
      subject: "Please review",
      text: "Text body",
      html: "<p>Html body</p>",
      headers: { "Message-ID": "<case-1.1@ofrecord.local>" },
    });
    expect(result).toEqual({ providerMessageId: "abc123" });
    expect(calls[0]?.url).toBe("http://mail.test/api/v1/send");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(JSON.parse(calls[0]?.init?.body as string)).toEqual({
      From: { Email: "no-reply@ofrecord.local", Name: "OfRecord" },
      To: [{ Email: "approver@example.com", Name: "Ada" }],
      Subject: "Please review",
      Text: "Text body",
      HTML: "<p>Html body</p>",
      Headers: { "Message-ID": "<case-1.1@ofrecord.local>" },
    });
  });

  it("sends under the name a message gives, on the same address, with its reply address (2)", async () => {
    let sent: unknown;
    const fake = (async (_input: string | URL | Request, init?: RequestInit) => {
      sent = JSON.parse(init?.body as string);
      return Response.json({ ID: "x" });
    }) as typeof fetch;
    await mailpitEmail({
      url: "http://mail.test",
      from: { address: "no-reply@ofrecord.local", name: "OfRecord" },
      fetch: fake,
      clock,
      reports,
    }).send({
      to: [{ address: "dana@ferncliff.example" }],
      subject: "s",
      text: "t",
      html: "h",
      fromName: "Kettle Basin Community Action Agency via OfRecord",
      replyTo: { address: "avery@kettle.example", name: "Avery Admin" },
    });
    expect(sent).toMatchObject({
      From: {
        Email: "no-reply@ofrecord.local",
        Name: "Kettle Basin Community Action Agency via OfRecord",
      },
      ReplyTo: [{ Email: "avery@kettle.example", Name: "Avery Admin" }],
    });
  });

  it("takes mail to a simulated failure's domain without calling Mailpit, and reports it later through the hook, but for the one refused at send", async () => {
    const calls: Request[] = [];
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push(new Request(input, init));
      return Response.json({ ID: "never" });
    }) as typeof fetch;
    const email = mailpitEmail({
      url: "http://mail.test",
      from: { address: "no-reply@ofrecord.local" },
      fetch: fake,
      clock,
      reports: { ...reports, delayMs: 0 },
    });
    const message = { subject: "s", text: "t", html: "<p>h</p>", reference: "o:n" };
    for (const [domain, failure, permanent] of [
      ["bounce.ofrecord.test", "bounced", true],
      // A soft bounce, a full mailbox, which may take the next message (P-D2).
      ["mailboxfull.ofrecord.test", "bounced", false],
      ["Blocked.Ofrecord.Test", "blocked", true],
      ["complaint.ofrecord.test", "complained", true],
    ] as const) {
      calls.length = 0;
      const sent = await email.send({ ...message, to: [{ address: `rowan@${domain}` }] });
      if (!("providerMessageId" in sent)) throw new Error(`${domain} was refused at send.`);
      expect(sent.providerMessageId).toMatch(/^simulated-/);
      await expect.poll(() => calls.length).toBe(1);
      const [posted] = calls;
      expect(posted?.url).toBe(HOOK);
      expect(await email.deliveryReports?.read(posted as Request)).toEqual([
        {
          reference: "o:n",
          providerMessageId: sent.providerMessageId,
          failure,
          permanent,
          said: expect.any(String),
          at: expect.any(Date),
        },
      ]);
    }
    // SES's rejection at send refuses this message, not the address.
    calls.length = 0;
    expect(
      await email.send({ ...message, to: [{ address: "rowan@refused.ofrecord.test" }] }),
    ).toMatchObject({ refused: "blocked", permanent: false });
    expect(calls).toEqual([]);
    // A report signed with another secret is not the stand-in's.
    await expect(
      email.deliveryReports?.read(
        reportRequest(reportBody({ providerMessageId: "m", reference: "o:n" }), "other"),
      ),
    ).rejects.toSatisfy((e) => isPortError(e, "unauthorized"));
    // Nor is one signed more than five minutes ago, which is a replay.
    const old = Math.floor(Date.now() / 1000) - 6 * 60;
    await expect(
      email.deliveryReports?.read(
        reportRequest(reportBody({ providerMessageId: "m", reference: "o:n" }), SECRET, old),
      ),
    ).rejects.toSatisfy((e) => isPortError(e, "unauthorized"));
  });

  it("refuses a failed send, an unreachable service, and an empty recipient list", async () => {
    const failing = (async () =>
      new Response("no", { status: 500, statusText: "Broken" })) as typeof fetch;
    const email = mailpitEmail({
      url: "http://mail.test",
      from: { address: "a@b" },
      fetch: failing,
      clock,
      reports,
    });
    const message = { to: [{ address: "x@y" }], subject: "s", text: "t", html: "h" };
    await expect(email.send(message)).rejects.toSatisfy((e) => isPortError(e, "provider_error"));
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    await expect(
      mailpitEmail({
        url: "http://mail.test",
        from: { address: "a@b" },
        fetch: down,
        clock,
        reports,
      }).send(message),
    ).rejects.toSatisfy((e) => isPortError(e, "provider_error"));
    await expect(email.send({ ...message, to: [] })).rejects.toSatisfy((e) =>
      isPortError(e, "provider_error"),
    );
  });
});

describe.skipIf(!url)("mailpit end to end", () => {
  const base = url as string;
  // The inbox is shared with every other suite that runs against it, so nothing here clears it;
  // the message is found by its own id.
  it("sends through Mailpit and reads the message back", async () => {
    const email = mailpitEmail({
      url: base,
      from: { address: "no-reply@ofrecord.local", name: "OfRecord" },
      clock,
      reports,
    });
    const messageId = `case-12.${randomBytes(6).toString("hex")}@ofrecord.local`;
    const sent = await email.send({
      to: [{ address: "approver@example.com", name: "Ada Approver" }],
      subject: "Purchase request 12 needs your approval",
      text: "Open the link to approve.",
      html: '<p>Open the <a href="http://localhost:3000/a/1">link</a> to approve.</p>',
      headers: { "Message-ID": `<${messageId}>`, "X-OfRecord-Case": "12" },
    });
    if (!("providerMessageId" in sent)) throw new Error("Mailpit refused the message.");
    const { providerMessageId } = sent;
    const read = async (path: string) => {
      const at = `${base.replace(/\/+$/, "")}/api/v1/message/${providerMessageId}${path}`;
      return (await (await fetch(at)).json()) as Record<string, unknown>;
    };
    const message = await read("");
    expect(message.Subject).toBe("Purchase request 12 needs your approval");
    expect(message.To).toEqual([{ Name: "Ada Approver", Address: "approver@example.com" }]);
    expect(message.From).toEqual({ Name: "OfRecord", Address: "no-reply@ofrecord.local" });
    expect(message.Text).toContain("Open the link to approve.");
    expect(message.HTML).toContain('href="http://localhost:3000/a/1"');
    expect(message.MessageID).toBe(messageId);
    const headers = await read("/headers");
    expect(headers["X-Ofrecord-Case"] ?? headers["X-OfRecord-Case"]).toEqual(["12"]);
  });
});
