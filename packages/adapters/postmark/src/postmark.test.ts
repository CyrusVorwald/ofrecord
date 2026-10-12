import { isPortError } from "@ofrecord/ports";
import { describe, expect, it } from "vitest";
import { postmarkEmail } from "./postmark.ts";

const credentials = "postmark:s3cret";
const basic = (text: string) => `Basic ${Buffer.from(text).toString("base64")}`;

function adapter(answer: () => Response) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return answer();
  }) as typeof fetch;
  const email = postmarkEmail({
    url: "https://postmark.test/",
    serverToken: "token-1",
    from: { address: "no-reply@ofrecord.app", name: "OfRecord" },
    webhookCredentials: credentials,
    fetch: fake,
  });
  return { email, calls };
}

const message = {
  to: [{ address: "rowan@example.com", name: 'Rowan "R" Reviewer' }],
  subject: "Please review",
  text: "Text",
  html: "<p>Html</p>",
  headers: { "Message-ID": "<n.1@ofrecord.app>" },
  reference: "org:notice",
};

const report = (body: unknown, auth = basic(credentials)) =>
  new Request("https://app.test/hooks/email", {
    method: "POST",
    headers: { authorization: auth, "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

describe("postmark email", () => {
  it("sends with the server token, the reference as metadata, and answers Postmark's id", async () => {
    const { email, calls } = adapter(() =>
      Response.json({ MessageID: "pm-1", ErrorCode: 0, Message: "OK" }),
    );
    const result = await email.send({ ...message, fromName: "Acme via OfRecord" });
    expect(result).toEqual({ providerMessageId: "pm-1" });
    expect(calls[0]?.url).toBe("https://postmark.test/email");
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers["x-postmark-server-token"]).toBe("token-1");
    expect(JSON.parse(calls[0]?.init?.body as string)).toEqual({
      From: '"Acme via OfRecord" <no-reply@ofrecord.app>',
      To: '"Rowan \\"R\\" Reviewer" <rowan@example.com>',
      Subject: "Please review",
      TextBody: "Text",
      HtmlBody: "<p>Html</p>",
      MessageStream: "outbound",
      Headers: [{ Name: "Message-ID", Value: "<n.1@ofrecord.app>" }],
      Metadata: { ofrecord: "org:notice" },
    });
  });

  it("answers an inactive recipient as blocked, and any other refusal as a provider error", async () => {
    const inactive = adapter(() =>
      Response.json({ ErrorCode: 406, Message: "Inactive recipient." }, { status: 422 }),
    );
    expect(await inactive.email.send(message)).toEqual({
      refused: "blocked",
      said: "Inactive recipient.",
    });
    const other = adapter(() =>
      Response.json({ ErrorCode: 10, Message: "Bad token" }, { status: 401 }),
    );
    await expect(other.email.send(message)).rejects.toSatisfy((e) =>
      isPortError(e, "provider_error"),
    );
    const down = postmarkEmail({
      serverToken: "t",
      from: { address: "a@b.test" },
      webhookCredentials: credentials,
      fetch: (async () => {
        throw new Error("offline");
      }) as typeof fetch,
    });
    await expect(down.send(message)).rejects.toSatisfy((e) => isPortError(e, "provider_error"));
  });

  it("reads a hard bounce, a block, and a spam complaint by name, with the reference", async () => {
    const { email } = adapter(() => Response.json({}));
    const read = (body: unknown) => email.deliveryReports?.read(report(body));
    const bounce = {
      RecordType: "Bounce",
      Type: "HardBounce",
      TypeCode: 1,
      MessageID: "pm-1",
      Metadata: { ofrecord: "org:notice" },
      Description: "The server was unable to deliver your message.",
      BouncedAt: "2026-10-11T16:33:54Z",
    };
    expect(await read(bounce)).toEqual([
      {
        reference: "org:notice",
        providerMessageId: "pm-1",
        failure: "bounced",
        said: "HardBounce: The server was unable to deliver your message.",
        at: new Date("2026-10-11T16:33:54Z"),
      },
    ]);
    expect((await read({ ...bounce, Type: "Blocked", TypeCode: 100006 }))?.[0]?.failure).toBe(
      "blocked",
    );
    const complaint = { RecordType: "SpamComplaint", MessageID: "pm-2", Type: "SpamComplaint" };
    expect((await read(complaint))?.[0]).toMatchObject({ failure: "complained" });
    expect((await read(complaint))?.[0]?.reference).toBeUndefined();
  });

  it("reads a soft bounce, an auto-reply, and a delivery as no failure", async () => {
    const { email } = adapter(() => Response.json({}));
    for (const body of [
      { RecordType: "Bounce", Type: "SoftBounce", MessageID: "pm-1" },
      { RecordType: "Bounce", Type: "AutoResponder", MessageID: "pm-1" },
      { RecordType: "Delivery", MessageID: "pm-1" },
    ]) {
      expect(await email.deliveryReports?.read(report(body))).toEqual([]);
    }
  });

  it("refuses a report without the webhook's credentials, and one that does not parse", async () => {
    const { email } = adapter(() => Response.json({}));
    const body = { RecordType: "Bounce", Type: "HardBounce", MessageID: "pm-1" };
    for (const auth of ["", basic("postmark:wrong"), basic(`${credentials}x`), "Bearer abc"]) {
      await expect(email.deliveryReports?.read(report(body, auth))).rejects.toSatisfy((e) =>
        isPortError(e, "unauthorized"),
      );
    }
    for (const bad of ["not json", "[]", JSON.stringify({ RecordType: "Bounce" })]) {
      await expect(email.deliveryReports?.read(report(bad))).rejects.toSatisfy((e) =>
        isPortError(e, "invalid_input"),
      );
    }
  });
});
