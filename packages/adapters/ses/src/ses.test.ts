import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isPortError } from "@ofrecord/ports";
import { emailContract } from "@ofrecord/ports/testing";
import { describe, expect, it } from "vitest";
import { sesEmail } from "./ses.ts";
import { type SnsMessage, stringToSign } from "./sns.ts";

// A self-signed certificate and key made for these tests alone, valid for a century, standing in
// for SNS's signing certificate; `other.pem` is a second, which signs nothing here.
const fixtures = join(import.meta.dirname, "fixtures");
const pem = readFileSync(join(fixtures, "sns-test.pem"), "utf8");
const key = readFileSync(join(fixtures, "sns-test.key"), "utf8");
const otherPem = readFileSync(join(fixtures, "other.pem"), "utf8");

const region = "us-gov-west-1";
const topicArn = "arn:aws-us-gov:sns:us-gov-west-1:123456789012:ofrecord-email";
const certUrl = `https://sns.${region}.amazonaws.com/SimpleNotificationService-test.pem`;
const REJECTED = "rejected@example.com";

/** A fake SES and SNS: sends answer an id, a rejected address MessageRejected; the certificate is served. */
function provider(cert = pem) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  let n = 0;
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === certUrl) return new Response(cert);
    if (url.startsWith(`https://sns.${region}.amazonaws.com/?Action=ConfirmSubscription`))
      return new Response("<ConfirmSubscriptionResponse/>");
    if (url.endsWith("/v2/email/outbound-emails")) {
      const body = JSON.parse(String(init?.body)) as { Destination: { ToAddresses: string[] } };
      if (body.Destination.ToAddresses.some((a) => a.includes(REJECTED)))
        return Response.json(
          { message: "Email address is not verified." },
          {
            status: 400,
            headers: { "x-amzn-errortype": "MessageRejected:http://internal.amazon.com/" },
          },
        );
      return Response.json({ MessageId: `ses-${++n}` });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fake, calls };
}

const adapter = (fake: typeof fetch) =>
  sesEmail({
    region,
    credentials: { accessKeyId: "AK", secretAccessKey: "SECRET" },
    from: { address: "no-reply@ofrecord.app", name: "OfRecord" },
    topicArn,
    configurationSet: "ofrecord",
    fetch: fake,
    now: () => new Date("2026-10-12T12:00:00Z"),
  });

/** An SNS message signed with the test key, as SNS signs one. */
function signed(
  fields: Omit<
    SnsMessage,
    "Signature" | "SignatureVersion" | "SigningCertURL" | "TopicArn" | "MessageId" | "Timestamp"
  > &
    Partial<SnsMessage>,
): SnsMessage {
  const m = {
    MessageId: "4b5c1a2e-0000-4000-8000-000000000001",
    TopicArn: topicArn,
    Timestamp: "2026-10-12T11:59:00.000Z",
    SignatureVersion: "2",
    SigningCertURL: certUrl,
    ...fields,
  } as SnsMessage;
  const signer = createSign("RSA-SHA256");
  signer.update(stringToSign(m), "utf8");
  return { ...m, Signature: signer.sign(key, "base64") };
}

const post = (body: unknown) =>
  new Request("https://app.test/hooks/email", {
    method: "POST",
    headers: {
      "content-type": "text/plain; charset=UTF-8",
      "x-amz-sns-message-type": "Notification",
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const tags = (reference: string) => ({ ofrecord: [reference.replaceAll(":", "_")] });

/** SES's event for a failure, as a configuration set publishes it. */
const eventFor = (failure: string, messageId: string, reference: string) => {
  const mail = { messageId, tags: tags(reference) };
  if (failure === "bounced")
    return {
      eventType: "Bounce",
      mail,
      bounce: {
        bounceType: "Permanent",
        bounceSubType: "General",
        timestamp: "2026-10-11T12:00:01.000Z",
      },
    };
  if (failure === "blocked")
    return { eventType: "Reject", mail, reject: { reason: "Bad content" } };
  return {
    eventType: "Complaint",
    mail,
    complaint: { complaintFeedbackType: "abuse", timestamp: "2026-10-11T12:00:02.000Z" },
  };
};

emailContract(
  "ses",
  () => {
    const { fake } = provider();
    return {
      port: adapter(fake),
      refused: {
        message: { to: [{ address: REJECTED }], subject: "s", text: "t", html: "<p>h</p>" },
        failure: "blocked",
      },
      reports: {
        genuine: ({ providerMessageId, reference, failure }) =>
          post(
            signed({
              Type: "Notification",
              Message: JSON.stringify(eventFor(failure, providerMessageId, reference)),
            }),
          ),
        forged: ({ providerMessageId, reference, failure }) => {
          const real = signed({
            Type: "Notification",
            Message: JSON.stringify(eventFor(failure, providerMessageId, reference)),
          });
          return post({
            ...real,
            Message: JSON.stringify(eventFor(failure, "someone-else", reference)),
          });
        },
        malformed: () => post("not json"),
        ignored: ({ providerMessageId, reference }) =>
          post(
            signed({
              Type: "Notification",
              Message: JSON.stringify({
                eventType: "Delivery",
                mail: { messageId: providerMessageId, tags: tags(reference) },
              }),
            }),
          ),
      },
    };
  },
  { reports: true },
);

describe("ses email", () => {
  it("sends one SigV4-signed SES v2 request, with the reference as a tag and the configuration set", async () => {
    const { fake, calls } = provider();
    await adapter(fake).send({
      to: [{ address: "rowan@example.com", name: "Rowan" }],
      subject: "Hello",
      text: "Text",
      html: "<p>Html</p>",
      fromName: "Acme via OfRecord",
      replyTo: { address: "ana@acme.test", name: "Ana" },
      headers: { "Message-ID": "<n.1@ofrecord.app>" },
      reference: "org:notice",
    });
    const [call] = calls;
    expect(call?.url).toBe(`https://email.${region}.amazonaws.com/v2/email/outbound-emails`);
    const headers = call?.init?.headers as Record<string, string>;
    expect(headers.authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AK\/20261012\/us-gov-west-1\/ses\/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=[0-9a-f]{64}$/,
    );
    expect(JSON.parse(String(call?.init?.body))).toMatchObject({
      FromEmailAddress: '"Acme via OfRecord" <no-reply@ofrecord.app>',
      Destination: { ToAddresses: ['"Rowan" <rowan@example.com>'] },
      ReplyToAddresses: ['"Ana" <ana@acme.test>'],
      Content: { Simple: { Headers: [{ Name: "Message-ID", Value: "<n.1@ofrecord.app>" }] } },
      EmailTags: [{ Name: "ofrecord", Value: "org_notice" }],
      ConfigurationSetName: "ofrecord",
    });
  });

  it("reads each bounce as AWS describes it: a soft bounce after SES stopped retrying as undelivered, a suppressed address as blocked", async () => {
    const port = adapter(provider().fake);
    const mail = { messageId: "ses-1", tags: tags("a:b") };
    const read = (event: unknown) =>
      port.deliveryReports?.read(
        post(signed({ Type: "Notification", Message: JSON.stringify(event) })),
      );
    const failureOf = async (bounceType: string, bounceSubType?: string) =>
      (
        await read({
          notificationType: "Bounce",
          mail,
          bounce: { bounceType, ...(bounceSubType ? { bounceSubType } : {}) },
        })
      )?.map((r) => `${r.failure}${r.permanent ? "" : " for now"}`)[0] ?? null;
    // Permanent as SES's suppression list judges it: a hard bounce, never a soft one (P-D2).
    const cases: [string, string | undefined, string | null][] = [
      ["Permanent", "General", "bounced"],
      ["Permanent", "NoEmail", "bounced"],
      ["Permanent", "Suppressed", "blocked"],
      ["Permanent", "OnAccountSuppressionList", "blocked"],
      ["Permanent", "OnTenantSuppressionList", "blocked"],
      ["Permanent", "UnsubscribedRecipient", "blocked"],
      ["Permanent", "EmailValidationSuppressed", "blocked"],
      // SES reports a soft bounce only once it has stopped retrying: the message was not delivered,
      // but the address may take the next one.
      ["Transient", "MailboxFull", "bounced for now"],
      ["Transient", "MessageTooLarge", "blocked for now"],
      ["Transient", "ContentRejected", "blocked for now"],
      ["Transient", "AttachmentRejected", "blocked for now"],
      ["Undetermined", "Undetermined", "bounced for now"],
      ["Undetermined", undefined, "bounced for now"],
      // As often an out-of-office reply as a failure.
      ["Transient", "General", null],
    ];
    for (const [type, sub, failure] of cases)
      expect(await failureOf(type, sub), `${type} ${sub}`).toBe(failure);
    expect(
      await read({
        notificationType: "Bounce",
        mail,
        bounce: { bounceType: "Transient", bounceSubType: "MailboxFull" },
      }),
    ).toMatchObject([
      {
        failure: "bounced",
        permanent: false,
        reference: "a:b",
        providerMessageId: "ses-1",
        said: "Bounce: Transient, MailboxFull",
      },
    ]);
  });

  it("reads a complaint as complained, a not-spam report as none, and a suppressed complaint as blocked", async () => {
    const port = adapter(provider().fake);
    const mail = { messageId: "ses-1", tags: tags("a:b") };
    const read = async (complaint: Record<string, unknown>) =>
      (
        await port.deliveryReports?.read(
          post(
            signed({
              Type: "Notification",
              Message: JSON.stringify({ notificationType: "Complaint", mail, complaint }),
            }),
          ),
        )
      )?.map((r) => (r.permanent ? r.failure : "not permanent"));
    expect(await read({ complaintFeedbackType: "abuse" })).toEqual(["complained"]);
    expect(await read({})).toEqual(["complained"]);
    expect(await read({ complaintFeedbackType: "not-spam" })).toEqual([]);
    expect(await read({ complaintSubType: "OnAccountSuppressionList" })).toEqual(["blocked"]);
    expect(await read({ complaintSubType: null, complaintFeedbackType: "abuse" })).toEqual([
      "complained",
    ]);
  });

  it("refuses a message of another topic, a certificate off SNS's host, or another certificate", async () => {
    const message = { Type: "Notification" as const, Message: "{}" };
    const refused = async (fake: typeof fetch, m: unknown) =>
      expect(adapter(fake).deliveryReports?.read(post(m))).rejects.toSatisfy((e) =>
        isPortError(e, "unauthorized"),
      );
    const { fake } = provider();
    await refused(fake, signed({ ...message, TopicArn: "arn:aws:sns:us-east-1:1:other" }));
    for (const url of [
      "https://sns.us-gov-west-1.amazonaws.com.evil.test/cert.pem",
      "http://sns.us-gov-west-1.amazonaws.com/cert.pem",
      "https://sns.us-east-1.amazonaws.com/cert.pem",
      "https://sns.us-gov-west-1.amazonaws.com/cert.txt",
    ])
      await refused(fake, signed({ ...message, SigningCertURL: url }));
    await refused(provider(otherPem).fake, signed(message));
    // Signed by SNS, but long ago: a replay (static review, SNS); or dated an hour ahead.
    await refused(fake, signed({ ...message, Timestamp: "2026-10-12T10:30:00.000Z" }));
    await refused(fake, signed({ ...message, Timestamp: "2026-10-12T13:01:00.000Z" }));
    // Inside the hour either way, it is read.
    for (const Timestamp of ["2026-10-12T11:01:00.000Z", "2026-10-12T12:59:00.000Z"])
      expect(
        await adapter(fake).deliveryReports?.read(post(signed({ ...message, Timestamp }))),
      ).toEqual([]);
  });

  it("refuses a send SES answers 503 as provider_error, to be tried again", async () => {
    const down = (async () => new Response("busy", { status: 503 })) as unknown as typeof fetch;
    await expect(
      adapter(down).send({
        to: [{ address: "ada@example.test" }],
        subject: "s",
        text: "t",
        html: "h",
      }),
    ).rejects.toMatchObject({ code: "provider_error" });
  });

  it("names a sender whose display name is not ASCII as an RFC 2047 encoded word, as SES requires", async () => {
    // Static review C-9.
    const { fake, calls } = provider();
    await adapter(fake).send({
      to: [{ address: "ada@example.test", name: "Zoë Ångström" }],
      subject: "s",
      text: "t",
      html: "<p>t</p>",
      reference: "notice:1",
    });
    const body = JSON.parse(String(calls.at(-1)?.init?.body)) as {
      Destination: { ToAddresses: string[] };
    };
    expect(body.Destination.ToAddresses).toEqual([
      `=?UTF-8?B?${Buffer.from("Zoë Ångström").toString("base64")}?= <ada@example.test>`,
    ]);
  });

  it("answers a report it cannot check yet as one to try again, never a refusal SNS would discard", async () => {
    const message = signed({ Type: "Notification" as const, Message: "{}" });
    const later = async (fake: typeof fetch, m: unknown) =>
      expect(adapter(fake).deliveryReports?.read(post(m))).rejects.toSatisfy((e) =>
        isPortError(e, "provider_error"),
      );
    const answering = (status: number) =>
      (async () => new Response("", { status })) as typeof fetch;
    // SNS's certificate host answers an error, or cannot be reached.
    await later(answering(500), message);
    await later(answering(404), message);
    await later(
      (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
      message,
    );
    // The pinned topic still signs with version 1: the operator's setting, not a forgery.
    await later(provider().fake, { ...message, SignatureVersion: "1" });
    // A failed read is not remembered: the same adapter reads the certificate when SNS tries again.
    let up = false;
    const { fake } = provider();
    const flaky = (async (input: string | URL | Request, init?: RequestInit) =>
      up ? fake(input, init) : new Response("", { status: 503 })) as typeof fetch;
    const ses = adapter(flaky);
    await expect(ses.deliveryReports?.read(post(message))).rejects.toSatisfy((e) =>
      isPortError(e, "provider_error"),
    );
    up = true;
    expect(await ses.deliveryReports?.read(post(message))).toEqual([]);
  });

  it("confirms a signed subscription on SNS's host, and refuses one whose address is elsewhere", async () => {
    const { fake, calls } = provider();
    const subscribe = `https://sns.${region}.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${topicArn}&Token=t`;
    const confirmation = signed({
      Type: "SubscriptionConfirmation",
      Message: "You have chosen to subscribe.",
      Token: "t",
      SubscribeURL: subscribe,
    });
    expect(await adapter(fake).deliveryReports?.read(post(confirmation))).toEqual([]);
    expect(calls.some((c) => c.url === subscribe)).toBe(true);
    const elsewhere = signed({
      Type: "SubscriptionConfirmation",
      Message: "x",
      Token: "t",
      SubscribeURL: "https://evil.test/confirm",
    });
    await expect(adapter(fake).deliveryReports?.read(post(elsewhere))).rejects.toSatisfy((e) =>
      isPortError(e, "unauthorized"),
    );
  });
});
