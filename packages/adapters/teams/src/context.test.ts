import { createHash } from "node:crypto";
import type { Server } from "node:http";
import { type ContextAccess, isPortError } from "@ofrecord/ports";
import { contextSourceContract, serve } from "@ofrecord/ports/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clouds } from "./cloud.ts";
import { fakeTeams } from "./fake.ts";
import { graphInstant } from "./graph.ts";
import { graphOutlook, outlookItemId, subjectOf, threadKey } from "./outlook.ts";
import { graphTeamsMessages, plainText, teamsKeyPlace, teamsLinkPlace } from "./teams-messages.ts";

/**
 * Outlook mail threads and Teams messages through Graph against the fake Teams, which answers from
 * `drafted-graph/mail.json` and `teams-messages.json`; no tenant is signed in to and no one's mail
 * is read.
 */
const APP_ID = "00000000-0000-4000-8000-0000000000aa";
const clock = { now: () => new Date() };
const ROOT = "<CAJ7cedar-coi-1@mail.cedarpike.example>";

let server: Server;
let origin = "";
let fake: ReturnType<typeof fakeTeams>;
/** Each path the adapters asked, in order. */
const asked: string[] = [];

beforeAll(async () => {
  let handle: (r: Request) => Promise<Response> = async () => new Response(null, { status: 503 });
  const served = await serve((request) => handle(request));
  server = served.server;
  origin = served.origin;
  handle = (request) => {
    asked.push(new URL(request.url).pathname);
    return fakeOf().surface.fetch(request);
  };
});
afterAll(() => new Promise<void>((done) => server?.close(() => done())));

/** A fresh fake per test, so a removal in one is not seen by the next. */
let current: ReturnType<typeof fakeTeams> | undefined;
const fakeOf = () => {
  current ??= fakeTeams({ publicUrl: origin, appId: APP_ID, botEndpoint: `${origin}/bot` });
  return current;
};
const fresh = () => {
  current = undefined;
  fake = fakeOf();
  return fake;
};

const options = () => ({ cloud: fake.cloud, appId: APP_ID, appSecret: "secret", clock });

const verifier = "a-verifier-of-at-least-forty-three-characters-long-xyz";

/** A person's grant for `account`, through the fake's sign-in, keeping each rotated token. */
async function grantFor(account: string) {
  const outlook = graphOutlook(options());
  const redirectUri = `${origin}/accounts/connected`;
  const signIn = outlook.signIn;
  if (!signIn) throw new Error("Outlook signs in.");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const back = await fetch(
    signIn.authorizeUrl({ state: "s", challenge, redirectUri, loginHint: account }),
    { redirect: "manual" },
  );
  const code = new URL(back.headers.get("location") ?? "").searchParams.get("code") ?? "";
  const granted = await signIn.exchange({ code, verifier, redirectUri });
  const grant = {
    refreshToken: granted.refreshToken,
    rotated(next: string) {
      grant.refreshToken = next;
    },
  };
  return { outlook, grant, granted };
}

contextSourceContract(
  "outlook mail on the recording",
  async () => {
    fresh();
    const { outlook, grant } = await grantFor("reviewer@example.com");
    return {
      source: outlook,
      account: null,
      access: { grant },
      item: { url: fake.graph.outlookLink("AAMkAGreviewer-cedar-1"), externalId: ROOT },
      missingUrl: fake.graph.outlookLink("AAMkAGnot-there"),
      foreignUrl: "https://example.com/mail/inbox/id/AAMkAGreviewer-cedar-1",
      remove: async () => fake.graph.removeMail("reviewer@example.com", ROOT),
      inbox: {
        access: { tenantId: fake.graph.teamsTenantId, mailbox: "cases@example.com" },
        since: new Date("2026-10-01T00:00:00Z"),
        async deliver() {
          fake.graph.deliverMail("cases@example.com", {
            id: "AAMkAGcases-contract-1",
            conversationId: "AAQkAGcases-conv-contract",
            internetMessageId: "<contract-1@example.com>",
            subject: "Delivered",
            from: { emailAddress: { name: "Ada Approver", address: "approver@example.com" } },
            toRecipients: [
              { emailAddress: { address: "cases+purchasing-3-0123456789abcdef@example.com" } },
            ],
            receivedDateTime: "2026-10-05T10:00:00Z",
            uniqueBody: { contentType: "text", content: "Delivered now." },
          });
          return "<contract-1@example.com>";
        },
      },
    };
  },
  { optional: ["signIn", "attachment", "inbox"] },
);

contextSourceContract(
  "teams messages on the recording",
  async () => {
    fresh();
    return {
      source: graphTeamsMessages(options()),
      account: null,
      access: {
        tenantId: fake.graph.teamsTenantId,
        member: fake.graph.oidOf("reviewer@example.com"),
      },
      item: {
        url: fake.graph.teamsLink("1760000000101"),
        externalId: `thread/channel/6f3a2b1c-0d9e-4f8a-b7c6-5d4e3f2a1b0c/${encodeURIComponent("19:procurement@thread.tacv2")}/1760000000101`,
      },
      missingUrl: `${fake.cloud.teamsWeb}/l/message/${encodeURIComponent("19:procurement@thread.tacv2")}/1760000000999?groupId=6f3a2b1c-0d9e-4f8a-b7c6-5d4e3f2a1b0c`,
      foreignUrl: "https://example.com/l/message/19%3Ax/1",
      remove: async () => fake.graph.removeTeamsMessage("1760000000101"),
      // Someone in the tenant who is not among the team's members.
      nonMember: fake.graph.oidOf("stranger@example.com"),
    };
  },
  { optional: ["checksMember"] },
);

describe("outlook mail", () => {
  it("asks each app's scopes only when it is connected, and says which apps a grant serves (N-scopes)", async () => {
    fresh();
    const signIn = graphOutlook(options()).signIn;
    const mail = signIn?.scopesFor?.(["outlook"]) ?? [];
    expect(mail).toEqual(["openid", "email", "offline_access", "Mail.Read", "Calendars.Read"]);
    expect(signIn?.scopesFor?.(["outlook", "teams"])).toEqual([
      ...mail,
      "Chat.Read",
      "ChannelMessage.Read.All",
    ]);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const redirectUri = `${origin}/accounts/connected`;
    const url = signIn?.authorizeUrl({ state: "s", challenge, redirectUri, scopes: mail }) ?? "";
    expect(new URL(url).searchParams.get("scope")).toBe(mail.join(" "));
    const back = await fetch(url, { redirect: "manual" });
    const code = new URL(back.headers.get("location") ?? "").searchParams.get("code") ?? "";
    const granted = await signIn?.exchange({ code, verifier, redirectUri, scopes: mail });
    expect(signIn?.appsGranted?.(granted?.scopes ?? [])).toEqual(["outlook"]);
  });

  it("asks for read scopes alone, the ones search needs too, so one connection serves both", () => {
    fresh();
    const scopes = graphOutlook(options()).signIn?.scopes ?? [];
    expect(scopes).toContain("Mail.Read");
    for (const s of scopes)
      expect(s).toMatch(/^(openid|email|offline_access|[A-Za-z]+\.Read(\.All)?)$/);
  });

  it("names the account's tenant and object id, and signs in at the organization's tenant alone (SB-6)", async () => {
    fresh();
    const { outlook, granted } = await grantFor("reviewer@example.com");
    expect(granted).toMatchObject({
      tenantId: fake.graph.teamsTenantId,
      subject: fake.graph.oidOf("reviewer@example.com"),
    });
    const url = outlook.signIn?.authorizeUrl({
      state: "s",
      challenge: "c",
      redirectUri: `${origin}/accounts/connected`,
      tenant: fake.graph.teamsTenantId,
    });
    expect(new URL(url ?? "").pathname).toContain(
      `/${fake.graph.teamsTenantId}/oauth2/v2.0/authorize`,
    );
  });

  it("reads the whole thread oldest first, its outside sender marking it outside text", async () => {
    fresh();
    const { outlook, grant, granted } = await grantFor("reviewer@example.com");
    expect(granted.scopes).toContain("Mail.Read");
    const thread = await outlook.resolve({
      account: null,
      url: fake.graph.outlookLink("AAMkAGreviewer-cedar-2"),
      access: { grant },
    });
    expect(thread).toMatchObject({
      kind: "mail_thread",
      externalId: ROOT,
      title: "Certificate of insurance for the retention review",
      author: { name: "Dana Pike", address: "dana@cedarpike.example" },
      outside: true,
    });
    expect(thread?.text?.indexOf("Hello Rowan")).toBeLessThan(
      thread?.text?.indexOf("Thanks Dana") ?? 0,
    );
    expect(thread?.occurredAt.toISOString()).toBe("2026-10-02T16:30:00.000Z");
    // The inline logo is the signature's, not a file anyone sent.
    expect(thread?.attachments?.map((a) => a.name)).toEqual(["Cedar & Pike COI.pdf"]);
  });

  it("lists a thread's attachments in the thread's own read, never one read per message", async () => {
    fresh();
    const { outlook, grant } = await grantFor("reviewer@example.com");
    asked.length = 0;
    const thread = await outlook.fetch({ account: null, externalId: ROOT, access: { grant } });
    expect(thread?.attachments?.length).toBeGreaterThan(0);
    expect(asked.filter((p) => p.endsWith("/attachments"))).toEqual([]);
  });

  it("keeps the newest refresh token Entra rotated to", async () => {
    fresh();
    const { outlook, grant } = await grantFor("reviewer@example.com");
    const first = grant.refreshToken;
    await outlook.resolve({
      account: null,
      url: fake.graph.outlookLink("AAMkAGreviewer-budget-1"),
      access: { grant },
    });
    expect(grant.refreshToken).not.toBe(first);
  });

  it("tells every caller that waited on one renewal the refresh token Entra rotated to", async () => {
    fresh();
    const { outlook, grant } = await grantFor("reviewer@example.com");
    const first = grant.refreshToken;
    const other = { ...grant, rotated: (next: string) => kept.push(next) };
    const kept: string[] = [];
    const url = fake.graph.outlookLink("AAMkAGreviewer-budget-1");
    await Promise.all([
      outlook.resolve({ account: null, url, access: { grant } }),
      outlook.resolve({ account: null, url, access: { grant: other } }),
    ]);
    expect(grant.refreshToken).not.toBe(first);
    expect(kept).toEqual([grant.refreshToken]);
  });

  it("marks a thread among the domain's own people inside", async () => {
    fresh();
    const { outlook, grant } = await grantFor("reviewer@example.com");
    const thread = await outlook.resolve({
      account: null,
      url: fake.graph.outlookLink("AAMkAGreviewer-budget-1"),
      access: { grant },
    });
    expect(thread).toMatchObject({ outside: false, title: "Regional offices budget" });
  });

  it("refuses its own link without a grant, and a grant that ended", async () => {
    fresh();
    const outlook = graphOutlook(options());
    const url = fake.graph.outlookLink("AAMkAGreviewer-budget-1");
    await expect(outlook.resolve({ account: null, url })).rejects.toSatisfy((e) =>
      isPortError(e, "not_consented"),
    );
    const ended: ContextAccess = { grant: { refreshToken: "revoked-refresh-token" } };
    await expect(outlook.resolve({ account: null, url, access: ended })).rejects.toSatisfy((e) =>
      isPortError(e, "access_revoked"),
    );
  });

  it("reads an attachment's bytes", async () => {
    fresh();
    const { outlook, grant } = await grantFor("reviewer@example.com");
    const thread = await outlook.resolve({
      account: null,
      url: fake.graph.outlookLink("AAMkAGreviewer-cedar-1"),
      access: { grant },
    });
    const [coi] = thread?.attachments ?? [];
    const file = await outlook.attachment?.({
      access: { grant },
      externalId: ROOT,
      attachmentId: coi?.id ?? "",
    });
    expect(file?.name).toBe("Cedar & Pike COI.pdf");
    expect(await new Response(file?.body).text()).toContain("Certificate of insurance");
  });

  it("streams an attachment's raw bytes from $value, never as base64 inside JSON", async () => {
    // Runtime audit R2-9: a 25 MB attachment read as JSON was held about five times over.
    fresh();
    const { outlook, grant } = await grantFor("reviewer@example.com");
    const thread = await outlook.resolve({
      account: null,
      url: fake.graph.outlookLink("AAMkAGreviewer-cedar-1"),
      access: { grant },
    });
    const [coi] = thread?.attachments ?? [];
    asked.length = 0;
    const file = await outlook.attachment?.({
      access: { grant },
      externalId: ROOT,
      attachmentId: coi?.id ?? "",
    });
    expect(file?.body).toBeInstanceOf(ReadableStream);
    expect(asked.filter((p) => p.endsWith("/$value"))).toHaveLength(1);
    expect(await new Response(file?.body).text()).toContain("Certificate of insurance");
  });

  it("reads the case mailbox's new mail with the app's own access, then only what is newer", async () => {
    fresh();
    const outlook = graphOutlook(options());
    const access = { tenantId: fake.graph.teamsTenantId, mailbox: "cases@example.com" };
    const first = await outlook.inbox?.({
      access,
      cursor: null,
      since: new Date("2026-10-01T00:00:00Z"),
    });
    const byKey = new Map(first?.items.map((i) => [i.externalId, i]));
    // A copy of a reply is the thread the person linked: the same root, the same item.
    expect(byKey.get(ROOT)?.addressedTo).toContain(
      "cases+purchasing-3-0123456789abcdef@example.com",
    );
    // A forward's writer is unknown, so its words are outside text, whoever forwarded it.
    expect(byKey.get("<fw-quote-1@example.com>")).toMatchObject({
      outside: true,
      title: "Quote from Cedar & Pike",
      author: { address: "requester@example.com" },
    });
    expect(byKey.get("<fw-quote-1@example.com>")?.attachments?.map((a) => a.name)).toEqual([
      "Quote.pdf",
    ]);
    const again = await outlook.inbox?.({
      access,
      cursor: first?.cursor ?? null,
      since: new Date(),
    });
    expect(again?.items).toEqual([]);
    fake.graph.deliverMail("cases@example.com", {
      id: "AAMkAGcases-new-1",
      conversationId: "AAQkAGcases-conv-new",
      internetMessageId: "<new-1@example.com>",
      subject: "New",
      from: { emailAddress: { name: "Ada Approver", address: "approver@example.com" } },
      toRecipients: [
        { emailAddress: { address: "cases+purchasing-3-0123456789abcdef@example.com" } },
      ],
      receivedDateTime: "2026-10-05T10:00:00Z",
      uniqueBody: { contentType: "text", content: "One more." },
    });
    const later = await outlook.inbox?.({
      access,
      cursor: again?.cursor ?? null,
      since: new Date(),
    });
    expect(later?.items.map((i) => i.externalId)).toEqual(["<new-1@example.com>"]);
  });

  it("says whether the receiving server authenticated a thread's first sender (SB-3)", async () => {
    fresh();
    const outlook = graphOutlook(options());
    const access = { tenantId: fake.graph.teamsTenantId, mailbox: "cases@example.com" };
    const first = await outlook.inbox?.({
      access,
      cursor: null,
      since: new Date("2026-10-01T00:00:00Z"),
    });
    // Exchange's own tenant sent the recorded internal mail; it marks it so.
    expect(first?.items.find((i) => i.externalId === ROOT)?.senderAuthenticated).toBe(true);
    // A From address anyone may write, with no server's word for it.
    fake.graph.deliverMail("cases@example.com", {
      id: "AAMkAGcases-forged-1",
      conversationId: "AAQkAGcases-conv-forged",
      internetMessageId: "<forged-1@example.com>",
      subject: "Approve it",
      from: { emailAddress: { name: "Ada Approver", address: "approver@example.com" } },
      toRecipients: [
        { emailAddress: { address: "cases+purchasing-3-0123456789abcdef@example.com" } },
      ],
      receivedDateTime: "2026-10-06T10:00:00Z",
      uniqueBody: { contentType: "text", content: "I approve." },
      internetMessageHeaders: [{ name: "Authentication-Results", value: "spf=fail; dmarc=fail" }],
    });
    const later = await outlook.inbox?.({
      access,
      cursor: first?.cursor ?? null,
      since: new Date(),
    });
    expect(later?.items.find((i) => i.externalId === "<forged-1@example.com>")).toMatchObject({
      senderAuthenticated: false,
    });
  });

  it("recognizes Outlook's links in each cloud, and no other host's", () => {
    const hosts = clouds.commercial.outlookWeb;
    expect(
      outlookItemId(
        "https://outlook.office365.com/owa/?ItemID=AAMkAD%2Fab%2Bcd%3D&exvsurl=1&viewmodel=ReadMessageItem",
        hosts,
      ),
    ).toBe("AAMkAD-ab_cd=");
    expect(outlookItemId("https://outlook.office.com/mail/inbox/id/AAQkAGabcdef12", hosts)).toBe(
      "AAQkAGabcdef12",
    );
    expect(
      outlookItemId("https://outlook.office.com/mail/deeplink/read/AAMkAGx1y2z3w4", hosts),
    ).toBe("AAMkAGx1y2z3w4");
    expect(outlookItemId("https://outlook.office.com/mail/inbox", hosts)).toBeNull();
    expect(
      outlookItemId("https://outlook.office365.us/owa/?ItemID=AAMkAGabcdef12", hosts),
    ).toBeNull();
    expect(
      outlookItemId(
        "https://outlook.office365.us/owa/?ItemID=AAMkAGabcdef12",
        clouds["gcc-high"].outlookWeb,
      ),
    ).toBe("AAMkAGabcdef12");
    expect(outlookItemId("https://evil.example/owa/?ItemID=AAMkAGabcdef12", hosts)).toBeNull();
  });

  it("keys a thread by its root's Message-ID and titles it without prefixes", () => {
    expect(
      threadKey({
        internetMessageId: "<c@x>",
        internetMessageHeaders: [{ name: "References", value: "<a@x> <b@x>" }],
      }),
    ).toBe("<a@x>");
    expect(
      threadKey({
        internetMessageId: "<c@x>",
        internetMessageHeaders: [{ name: "In-Reply-To", value: "<b@x>" }],
      }),
    ).toBe("<b@x>");
    expect(threadKey({ internetMessageId: "<c@x>" })).toBe("<c@x>");
    expect(subjectOf("RE: Fw: RE:  Quote")).toBe("Quote");
  });
});

describe("teams messages", () => {
  it("reads a channel post and its replies, a guest's reply marking it outside text", async () => {
    fresh();
    const thread = await graphTeamsMessages(options()).resolve({
      account: null,
      url: fake.graph.teamsLink("1760000000102", "1760000000101"),
      access: {
        tenantId: fake.graph.teamsTenantId,
        member: fake.graph.oidOf("reviewer@example.com"),
      },
    });
    expect(thread).toMatchObject({
      kind: "chat_thread",
      title: "Second quote for the records retention review",
      author: { name: "Rowan Reviewer" },
      outside: true,
    });
    expect(thread?.text).toContain("Cedar & Pike came in at 126,500.");
    expect(thread?.text).toContain("Harbor Records (Guest)");
  });

  it("reads one message of a chat, titled by its first words", async () => {
    fresh();
    const m = await graphTeamsMessages(options()).resolve({
      account: null,
      url: fake.graph.teamsLink("1760000000201"),
      access: { tenantId: fake.graph.teamsTenantId, member: fake.graph.oidOf("admin@example.com") },
    });
    expect(m).toMatchObject({
      title: "The regional offices line has 140,000 left this year.",
      outside: false,
    });
  });

  it("reads a link only for a member of its chat, and only once their account is connected (SB-2)", async () => {
    fresh();
    const teams = graphTeamsMessages(options());
    const url = fake.graph.teamsLink("1760000000201");
    const as = (account?: string) =>
      teams.resolve({
        account: null,
        url,
        access: {
          tenantId: fake.graph.teamsTenantId,
          ...(account ? { member: fake.graph.oidOf(account) } : {}),
        },
      });
    // The approver is not in the chat, though the app's token could read it.
    await expect(as("approver@example.com")).rejects.toSatisfy((e) => isPortError(e, "forbidden"));
    await expect(as()).rejects.toSatisfy((e) => isPortError(e, "not_consented"));
    expect(teams.checksMember).toEqual({ provider: "microsoft" });
  });

  it("marks an app's or a bot's post outside text, as an incoming webhook relays anyone (SA-5)", async () => {
    fresh();
    const m = await graphTeamsMessages(options()).resolve({
      account: null,
      url: fake.graph.teamsLink("1760000000301"),
      access: { tenantId: fake.graph.teamsTenantId, member: fake.graph.oidOf("admin@example.com") },
    });
    expect(m).toMatchObject({ author: { name: "Vendor portal" }, outside: true });
  });

  it("is forbidden a team that did not consent, and needs a tenant", async () => {
    fresh();
    const teams = graphTeamsMessages(options());
    const url = `${fake.cloud.teamsWeb}/l/message/19%3Ax%40thread.tacv2/1?groupId=0badc0de-0000-4000-8000-000000000403`;
    const member = fake.graph.oidOf("admin@example.com");
    await expect(
      teams.resolve({ account: null, url, access: { tenantId: fake.graph.teamsTenantId, member } }),
    ).rejects.toSatisfy((e) => isPortError(e, "forbidden"));
    await expect(teams.resolve({ account: null, url })).rejects.toSatisfy((e) =>
      isPortError(e, "not_consented"),
    );
  });

  it("parses links and keys both ways", () => {
    const web = clouds.commercial.teamsWeb;
    const place = teamsLinkPlace(
      `${web}/l/message/19%3Aabc%40thread.tacv2/1700000000002?groupId=g1&parentMessageId=1700000000001`,
      web,
    );
    expect(place).toEqual({
      in: "channel",
      teamId: "g1",
      channelId: "19:abc@thread.tacv2",
      rootId: "1700000000001",
      messageId: "1700000000002",
    });
    expect(
      teamsLinkPlace(`${web}/l/message/19%3Aabc/1?groupId=g`, "https://gov.teams.microsoft.us"),
    ).toBeNull();
    expect(teamsKeyPlace("message/chat/19%3Ac/5")).toEqual({
      place: { in: "chat", chatId: "19:c", messageId: "5" },
      thread: false,
    });
    expect(teamsKeyPlace("thread/chat/19%3Ac/5")).toBeNull();
    expect(plainText("<p>A &amp; B<br>C</p>")).toBe("A & B\nC");
    // Numeric references, decimal and hex, read as their characters; an escaped one stays escaped.
    expect(plainText("It&#8217;s Dana&#x27;s &amp;#39;")).toBe("It\u2019s Dana's &#39;");
    // Each reference is read once: what one decodes to is never read as another.
    expect(plainText("a &#38;lt;b&#38;gt; c")).toBe("a &lt;b&gt; c");
    expect(plainText("&#x26;amp;")).toBe("&amp;");
  });
});

describe("graphInstant", () => {
  it("reads a Graph dateTimeTimeZone in UTC, a zone it names kept, and none without a dateTime", () => {
    const at = (dateTime?: string) => graphInstant({ dateTime, timeZone: "UTC" })?.toISOString();
    expect(at("2026-10-21T15:00:00.0000000")).toBe("2026-10-21T15:00:00.000Z");
    expect(at("2026-10-21T15:00:00Z")).toBe("2026-10-21T15:00:00.000Z");
    expect(at("2026-10-21T15:00:00.5+02:00")).toBe("2026-10-21T13:00:00.500Z");
    expect(at()).toBeUndefined();
    expect(at("not a time")).toBeUndefined();
  });
});
