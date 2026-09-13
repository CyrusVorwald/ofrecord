import { randomBytes } from "node:crypto";
import { isPortError } from "@ofrecord/ports";
import { requireService } from "@ofrecord/ports/testing";
import { describe, expect, it } from "vitest";
import { mailpitEmail, mailpitInbox } from "./mailpit.ts";

const url = requireService("MAILPIT_URL");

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
      replyTo: { address: "case-1@ofrecord.local" },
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
      ReplyTo: [{ Email: "case-1@ofrecord.local" }],
      Headers: { "Message-ID": "<case-1.1@ofrecord.local>" },
    });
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
    const inbox = mailpitInbox({ url: base });
    const email = mailpitEmail({
      url: base,
      from: { address: "no-reply@ofrecord.local", name: "OfRecord" },
    });
    const messageId = `case-12.${randomBytes(6).toString("hex")}@ofrecord.local`;
    const { providerMessageId } = await email.send({
      to: [{ address: "approver@example.com", name: "Ada Approver" }],
      subject: "Purchase request 12 needs your approval",
      text: "Open the link to approve.",
      html: '<p>Open the <a href="http://localhost:3000/a/1">link</a> to approve.</p>',
      headers: { "Message-ID": `<${messageId}>`, "X-OfRecord-Case": "12" },
    });
    const message = await inbox.message(providerMessageId);
    expect(message.Subject).toBe("Purchase request 12 needs your approval");
    expect(message.To).toEqual([{ Name: "Ada Approver", Address: "approver@example.com" }]);
    expect(message.From).toEqual({ Name: "OfRecord", Address: "no-reply@ofrecord.local" });
    expect(message.Text).toContain("Open the link to approve.");
    expect(message.HTML).toContain('href="http://localhost:3000/a/1"');
    expect(message.MessageID).toBe(messageId);
    const headers = await inbox.headers(providerMessageId);
    expect(headers["X-Ofrecord-Case"] ?? headers["X-OfRecord-Case"]).toEqual(["12"]);
    const found = await inbox.search(`message-id:${messageId}`);
    expect(found.map((m) => m.ID)).toEqual([providerMessageId]);
    expect((await inbox.messages()).some((m) => m.ID === providerMessageId)).toBe(true);
  });
});
