import { randomBytes } from "node:crypto";
import { isPortError } from "@ofrecord/ports";
import { emailContract, requireService } from "@ofrecord/ports/testing";
import { describe, expect, it } from "vitest";
import { mailpitEmail } from "./mailpit.ts";

const url = requireService("MAILPIT_URL");

// Mailpit takes every message, refuses a simulated failure's domain, and posts no reports.
emailContract("mailpit", () => {
  let n = 0;
  const fake = (async () => Response.json({ ID: `mp-${++n}` })) as typeof fetch;
  return {
    port: mailpitEmail({
      url: "http://mail.test",
      from: { address: "no-reply@ofrecord.local" },
      fetch: fake,
    }),
    refused: {
      message: {
        to: [{ address: "rowan@bounce.ofrecord.test" }],
        subject: "s",
        text: "t",
        html: "<p>h</p>",
      },
      failure: "bounced",
    },
  };
});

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

  it("refuses mail to a simulated failure's domain without calling Mailpit", async () => {
    let called = 0;
    const fake = (async () => {
      called++;
      return Response.json({ ID: "never" });
    }) as typeof fetch;
    const email = mailpitEmail({
      url: "http://mail.test",
      from: { address: "no-reply@ofrecord.local" },
      fetch: fake,
    });
    const message = { subject: "s", text: "t", html: "<p>h</p>" };
    for (const [domain, failure, permanent] of [
      ["bounce.ofrecord.test", "bounced", true],
      // A soft bounce, a full mailbox, which may take the next message (P-D2).
      ["mailboxfull.ofrecord.test", "bounced", false],
      ["Blocked.Ofrecord.Test", "blocked", true],
      ["complaint.ofrecord.test", "complained", true],
    ] as const) {
      const result = await email.send({ ...message, to: [{ address: `rowan@${domain}` }] });
      expect(result).toMatchObject({ refused: failure, permanent });
    }
    expect(called).toBe(0);
  });

  it("refuses a failed send, an unreachable service, and an empty recipient list", async () => {
    const failing = (async () =>
      new Response("no", { status: 500, statusText: "Broken" })) as typeof fetch;
    const email = mailpitEmail({
      url: "http://mail.test",
      from: { address: "a@b" },
      fetch: failing,
    });
    const message = { to: [{ address: "x@y" }], subject: "s", text: "t", html: "h" };
    await expect(email.send(message)).rejects.toSatisfy((e) => isPortError(e, "provider_error"));
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    await expect(
      mailpitEmail({ url: "http://mail.test", from: { address: "a@b" }, fetch: down }).send(
        message,
      ),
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
