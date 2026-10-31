import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { byCodeUnit } from "@ofrecord/ports";

/** Outlook on the web as the fake writes its links; `.test` is reserved, so nothing calls it. */
export const FAKE_OUTLOOK_WEB = "https://outlook.ofrecord.test";

/**
 * Microsoft Graph's side of Teams meetings and Outlook calendars for development and tests, served
 * by the fake Teams (`fake.ts`) under its `graph` and `login` paths. It answers from responses
 * drafted from Microsoft's reference pages (`drafted-graph/`, whose README names them): the online meetings a join link names, their transcripts (with a
 * tenant that withholds speakers' names and one whose policy withholds transcripts), Copilot's
 * insights, subscriptions, and a calendar view; it signs a work account in to a calendar with the
 * authorization code flow and PKCE, as Entra does. Its control paths let a test or the dev demo make
 * a meeting's transcript appear and be told of it, as Graph tells a subscriber.
 */
type Json = Record<string, unknown>;

interface RecordedMeeting {
  name: string;
  tenantId: string;
  organizerId: string;
  threadId: string;
  onlineMeeting: Json;
  transcripts: (Json & { vtt: string })[];
  aiInsights: Json[];
  transcribesLater?: string;
}

interface Recording {
  tenants: Record<string, { transcripts: "allowed" | "disabled"; speakerAttribution: boolean }>;
  meetings: RecordedMeeting[];
  errors: Record<string, { status: number; body: Json }>;
  calendarView: { value: Json[] };
}

/**
 * A meeting whose transcript Teams makes later ended an hour before the fake started, its length
 * kept, as the recording's own dates would pass: OfRecord stops waiting a day after a meeting
 * ends (`platformStateAfter`), so a fixed date would turn the meeting "not transcribed" once it is
 * a day old.
 */
function endedLately(meetings: RecordedMeeting[]): void {
  const ended = Date.now() - 3_600_000;
  for (const m of meetings) {
    if (!m.transcribesLater) continue;
    const start = Date.parse(String(m.onlineMeeting.startDateTime));
    const end = Date.parse(String(m.onlineMeeting.endDateTime));
    m.onlineMeeting.startDateTime = new Date(ended - (end - start)).toISOString();
    m.onlineMeeting.endDateTime = new Date(ended).toISOString();
  }
}

const drafted = (file: string) => new URL(`./drafted-graph/${file}`, import.meta.url);

/** The recording, read afresh, so each fake starts from it. */
const graphRecording = (): Recording =>
  JSON.parse(readFileSync(drafted("recording.json"), "utf8")) as Recording;

const vtt = (file: string) => readFileSync(drafted(file), "utf8");

interface MailRecording {
  mailboxes: Record<string, { messages: Json[] }>;
}
interface TeamsRecording {
  tenantId: string;
  /** Each work account's Entra object id, which its ID token names and member lists hold. */
  users: Record<string, string>;
  channels: {
    teamId: string;
    channelId: string;
    members: string[];
    messages: (Json & { replies?: Json[] })[];
  }[];
  chats: { chatId: string; members: string[]; messages: Json[] }[];
  forbiddenTeams: string[];
}
interface SearchRecording {
  accounts: Record<string, { forbidden: string[]; driveItems: Json[]; events: Json[] }>;
}
const readJson = <T>(file: string) => JSON.parse(readFileSync(drafted(file), "utf8")) as T;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const error = (status: number, code: string) => json({ error: { code, message: code } }, status);

/** The thread a join link names, its escapes undone whatever their case. */
function threadOf(joinUrl: string): string | null {
  const at = joinUrl.indexOf("/l/meetup-join/");
  if (at < 0) return null;
  const [thread] = joinUrl.slice(at + "/l/meetup-join/".length).split("/");
  try {
    return thread ? decodeURIComponent(thread) : null;
  } catch {
    return null;
  }
}

const b64url = (data: Buffer | string) => Buffer.from(data).toString("base64url");
/** An unsigned ID token: the fake's token endpoint answers it directly, as Entra's does over TLS. */
const idToken = (claims: Json) =>
  `${b64url(JSON.stringify({ alg: "none", typ: "JWT" }))}.${b64url(JSON.stringify(claims))}.`;

export interface FakeGraphOptions {
  /** Where the fake is reached, without a trailing slash: `.../fake-teams`. */
  base: string;
  /** Whether a subscription's notification address is checked with its validation token first, as Graph does. */
  validateEndpoints?: boolean;
}

/** A refresh token the fake refuses, as Entra refuses one revoked or expired. */
export const REVOKED_REFRESH_TOKEN = "revoked-refresh-token";

export function fakeGraph(options: FakeGraphOptions) {
  const recording = graphRecording();
  endedLately(recording.meetings);
  /** App tokens by the tenant they were issued in; delegated tokens by account. */
  const appTokens = new Map<string, string>();
  const delegated = new Map<string, string>();
  const refreshes = new Map<string, string>();
  const codes = new Map<
    string,
    { challenge: string; redirectUri: string; account: string; scope: string; nonce?: string }
  >();
  const mail = readJson<MailRecording>("mail.json");
  const teams = readJson<TeamsRecording>("teams-messages.json");
  const search = readJson<SearchRecording>("search.json");
  /** Scopes granted per refresh token, as Entra keeps them across a rotation. */
  const grantedScopes = new Map<string, string>();
  const subscriptions = new Map<string, Json & { tenantId: string; clientState: string }>();
  /** Tenants whose administrator withdrew the app's consent, where Entra gives it no token. */
  const unconsented = new Set<string>();
  /** What Entra answers the app's next token requests in place of a token, in order. */
  const tokenRefusals: Response[] = [];

  /** A work account's object id: the recording's, else one made from its address, the same each time. */
  const oidOf = (account: string) => {
    const known = teams.users[account.toLowerCase()];
    if (known) return known;
    const h = createHash("sha256").update(account.toLowerCase()).digest("hex");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
  };

  const meetingByThread = (tenantId: string, organizerId: string, thread: string) =>
    recording.meetings.find(
      (m) => m.tenantId === tenantId && m.organizerId === organizerId && m.threadId === thread,
    );
  const meetingById = (tenantId: string, id: string) =>
    recording.meetings.find((m) => m.tenantId === tenantId && m.onlineMeeting.id === id);
  const bearer = (request: Request) =>
    (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");

  /** The app's own token in `tenant`, or what Entra answers in its place. */
  function appTokenFor(tenant: string): Response {
    const refusal = tokenRefusals.shift();
    if (refusal) return refusal;
    // Entra's answer for an app that has no service principal in the tenant.
    if (unconsented.has(tenant))
      return json(
        {
          error: "unauthorized_client",
          error_description:
            "AADSTS700016: Application with identifier was not found in the directory.",
        },
        400,
      );
    const access = `fake-${randomUUID()}`;
    appTokens.set(access, tenant);
    return json({ token_type: "Bearer", access_token: access, expires_in: 3600 });
  }

  /** Entra's token endpoint: client credentials for a tenant, or a work account's code and refresh. */
  async function token(request: Request, tenant: string): Promise<Response> {
    const form = new URLSearchParams(await request.text());
    const grant = form.get("grant_type");
    if (grant === "client_credentials") return appTokenFor(tenant);
    // A code or refresh token read against another tenant than its own, as Entra refuses it.
    if (tenant !== "organizations" && tenant !== teams.tenantId)
      return json(
        {
          error: "invalid_grant",
          error_description:
            "AADSTS700005: Provided Authorization Code is intended to use against other tenant, thus rejected.",
        },
        400,
      );
    const scope = grantScope(form);
    const nonce = codes.get(form.get("code") ?? "")?.nonce;
    const account = grantAccount(form);
    if (!account) return json({ error: "invalid_grant" }, 400);
    const access = `user-${randomUUID()}`;
    const refresh = `refresh-${randomUUID()}`;
    delegated.set(access, account);
    refreshes.set(refresh, account);
    grantedScopes.set(refresh, scope);
    return json({
      token_type: "Bearer",
      access_token: access,
      refresh_token: refresh,
      expires_in: 3600,
      scope,
      id_token: idToken({
        email: account,
        preferred_username: account,
        tid: teams.tenantId,
        oid: oidOf(account),
        ...(nonce ? { nonce } : {}),
      }),
    });
  }

  /** The scopes a code or refresh grant carries: those the sign-in asked for. */
  function grantScope(form: URLSearchParams): string {
    const fallback = "openid email offline_access Calendars.Read";
    if (form.get("grant_type") === "refresh_token")
      return grantedScopes.get(form.get("refresh_token") ?? "") ?? fallback;
    return codes.get(form.get("code") ?? "")?.scope ?? fallback;
  }

  /** The account a code or refresh grant is for, once; none when the fake did not issue it. */
  function grantAccount(form: URLSearchParams): string | null {
    if (form.get("grant_type") === "refresh_token") {
      const refresh = form.get("refresh_token") ?? "";
      const account = refreshes.get(refresh);
      refreshes.delete(refresh);
      return account ?? null;
    }
    const code = codes.get(form.get("code") ?? "");
    codes.delete(form.get("code") ?? "");
    const verifier = form.get("code_verifier") ?? "";
    const challenge = b64url(createHash("sha256").update(verifier).digest());
    if (!code || code.challenge !== challenge || code.redirectUri !== form.get("redirect_uri"))
      return null;
    return code.account;
  }

  /** Entra's sign-in page, which a work account passes at once: back to the app with a code. */
  function authorize(request: Request): Response {
    const asked = new URL(request.url).searchParams;
    const redirectUri = asked.get("redirect_uri") ?? "";
    const code = `code-${randomUUID()}`;
    codes.set(code, {
      challenge: asked.get("code_challenge") ?? "",
      redirectUri,
      account: asked.get("login_hint") || "reviewer@example.com",
      scope: asked.get("scope") ?? "",
      ...(asked.get("nonce") ? { nonce: asked.get("nonce") as string } : {}),
    });
    const back = new URL(redirectUri);
    back.searchParams.set("code", code);
    back.searchParams.set("state", asked.get("state") ?? "");
    return new Response(null, { status: 302, headers: { location: back.toString() } });
  }

  /** The meeting a join link's filter names, as `onlineMeetings?$filter=JoinWebUrl eq '...'`. */
  function byJoinUrl(tenant: string, organizerId: string, request: Request): Response {
    const filter = new URL(request.url).searchParams.get("$filter") ?? "";
    const link = /JoinWebUrl eq '(.*)'$/.exec(filter)?.[1]?.replace(/''/g, "'") ?? "";
    const thread = threadOf(link);
    const m = thread ? meetingByThread(tenant, organizerId, thread) : undefined;
    return json({ value: m ? [m.onlineMeeting] : [] });
  }

  /** A transcript's content: unattributed only where the tenant withholds speakers' names. */
  function content(tenant: string, request: Request, t: RecordedMeeting["transcripts"][number]) {
    const accept = request.headers.get("accept") ?? "text/vtt";
    const withheld = recording.errors.speakerAttributionNotAllowed;
    if (
      accept === "text/vtt" &&
      recording.tenants[tenant]?.speakerAttribution === false &&
      withheld
    )
      return json(withheld.body, withheld.status);
    return new Response(vtt(t.vtt), { headers: { "content-type": "text/vtt" } });
  }

  /** A meeting's transcripts, or one's content, unless the tenant's policy withholds them. */
  function transcripts(tenant: string, request: Request, m: RecordedMeeting, rest: string[]) {
    const refused = recording.errors.transcriptsDisabled;
    if (recording.tenants[tenant]?.transcripts === "disabled" && refused)
      return json(refused.body, refused.status);
    const [transcriptId, child] = rest;
    if (!transcriptId)
      return json({
        value: m.transcripts.map(({ vtt: _, ...t }) => ({ ...t, meetingId: m.onlineMeeting.id })),
      });
    const t = m.transcripts.find((x) => x.id === decodeURIComponent(transcriptId));
    return t && child === "content" ? content(tenant, request, t) : error(404, "NotFound");
  }

  /** Whether `userId` organized the meeting or is among its recorded attendees. */
  /** Graph's own reading: the organizer, or an attendee by `identity.user.id`, nothing nested elsewhere. */
  const invitedTo = (m: RecordedMeeting, userId: string) => {
    type Person = { identity?: { user?: { id?: string } } };
    const participants = (m.onlineMeeting.participants ?? {}) as {
      organizer?: Person;
      attendees?: Person[];
    };
    const ids = [participants.organizer, ...(participants.attendees ?? [])].map(
      (p) => p?.identity?.user?.id,
    );
    return m.organizerId === userId || ids.includes(userId);
  };

  /** `users/{organizer}/onlineMeetings...` as the tenant's app reads it. */
  function onlineMeetings(tenant: string, request: Request, parts: string[]): Response {
    const [, organizerId = "", , id, child, ...rest] = parts;
    if (!id) return byJoinUrl(tenant, organizerId, request);
    const m = meetingById(tenant, decodeURIComponent(id));
    // The meeting alone is answered under an invitee's path too; its transcripts only the organizer's.
    if (m && !child && invitedTo(m, organizerId)) return json(m.onlineMeeting);
    if (!m || m.organizerId !== organizerId) return error(404, "NotFound");
    return child === "transcripts" ? transcripts(tenant, request, m, rest) : json(m.onlineMeeting);
  }

  /** `copilot/users/{organizer}/onlineMeetings/{id}/aiInsights[/{insight}]`. */
  function aiInsights(tenant: string, parts: string[]): Response {
    const [, , , id = "", , insight] = parts;
    const m = meetingById(tenant, decodeURIComponent(id));
    if (!m) return error(404, "NotFound");
    if (!insight) return json({ value: m.aiInsights.map((i) => ({ id: i.id })) });
    const found = m.aiInsights.find((i) => i.id === decodeURIComponent(insight));
    return found ? json(found) : error(404, "NotFound");
  }

  async function subscribe(tenant: string, request: Request): Promise<Response> {
    const asked = (await request.json()) as Json;
    // Graph validates both addresses, each with its own challenge, even when they are one.
    if (options.validateEndpoints)
      for (const address of [asked.notificationUrl, asked.lifecycleNotificationUrl]) {
        if (address === undefined) continue;
        const challenge = `Validation: ${randomUUID()}`;
        const url = new URL(String(address));
        url.searchParams.set("validationToken", challenge);
        const echoed = await fetch(url, { method: "POST" }).then(
          (r) => r.text(),
          () => "",
        );
        if (echoed !== challenge) return error(400, "ValidationError");
      }
    const id = randomUUID();
    const made = {
      id,
      resource: String(asked.resource),
      changeType: asked.changeType,
      notificationUrl: asked.notificationUrl,
      lifecycleNotificationUrl: asked.lifecycleNotificationUrl,
      expirationDateTime: asked.expirationDateTime,
      clientState: String(asked.clientState ?? ""),
      tenantId: tenant,
    };
    subscriptions.set(id, made);
    const { clientState: _, ...shown } = made;
    return json(shown, 201);
  }

  async function subscription(tenant: string, request: Request, id: string): Promise<Response> {
    const found = subscriptions.get(id);
    if (!found || found.tenantId !== tenant) return error(404, "ResourceNotFound");
    if (request.method === "DELETE") {
      subscriptions.delete(id);
      return new Response(null, { status: 204 });
    }
    const asked = (await request.json()) as Json;
    found.expirationDateTime = asked.expirationDateTime;
    return json({ id, resource: found.resource, expirationDateTime: found.expirationDateTime });
  }

  function calendarView(request: Request): Response {
    if (!delegated.has(bearer(request))) return error(401, "InvalidAuthenticationToken");
    const asked = new URL(request.url).searchParams;
    const from = asked.get("startDateTime") ?? "";
    const to = asked.get("endDateTime") ?? "9999";
    const inRange = (e: Json) => {
      const at = `${String((e.start as Json).dateTime).slice(0, 19)}Z`;
      return at >= from.slice(0, 19) && at < to.slice(0, 19);
    };
    return json({ value: recording.calendarView.value.filter(inRange) });
  }

  /** Graph v1.0, as `/graph/v1.0/<path>`; every call but the calendar's needs an app token. */
  async function graph(request: Request, parts: string[]): Promise<Response> {
    const path = parts.slice(2);
    if (path[0] === "me" && path[1] === "calendarView") return calendarView(request);
    const account = delegated.get(bearer(request));
    if (account) return delegatedRoute(account, request, path);
    if (path[0] === "me") return error(401, "InvalidAuthenticationToken");
    const tenant = appTokens.get(bearer(request));
    if (!tenant) return error(401, "InvalidAuthenticationToken");
    return appRoute(tenant, request, path);
  }

  function appRoute(tenant: string, request: Request, path: string[]) {
    if (path[0] === "users") return userRoute(tenant, request, path);
    if (path[0] === "teams" || path[0] === "chats") return teamsRoute(tenant, path);
    if (path[0] === "copilot") return aiInsights(tenant, path.slice(1));
    if (path[0] !== "subscriptions") return error(404, "NotFound");
    if (request.method === "POST") return subscribe(tenant, request);
    return subscription(tenant, request, decodeURIComponent(path[1] ?? ""));
  }

  /** `users/{id}/...`: an organizer's meetings, or a mailbox the app reads. */
  function userRoute(tenant: string, request: Request, path: string[]) {
    if (path[2] === "onlineMeetings") return onlineMeetings(tenant, request, path);
    if (path[2] === "messages" || path[2] === "mailFolders")
      return mailRoute(decodeURIComponent(path[1] ?? ""), request, path.slice(2));
    return error(404, "NotFound");
  }

  const shown = ({ attachments: _, ...m }: Json) =>
    JSON.parse(JSON.stringify(m).replaceAll("{outlook}", FAKE_OUTLOOK_WEB)) as Json;
  const mailOf = (mailbox: string) => mail.mailboxes[mailbox.toLowerCase()]?.messages ?? [];

  /** `$filter=<field> eq '<value>'` or `receivedDateTime ge <instant>`, as Graph reads them. */
  function filtered(messages: Json[], request: Request): Json[] {
    const filter = new URL(request.url).searchParams.get("$filter") ?? "";
    const eq = /^(\w+) eq '(.*)'$/.exec(filter);
    if (eq) {
      const value = (eq[2] ?? "").replace(/''/g, "'");
      return messages.filter((m) => m[eq[1] ?? ""] === value);
    }
    const ge = /^receivedDateTime ge (\S+)$/.exec(filter);
    return ge ? messages.filter((m) => String(m.receivedDateTime) >= String(ge[1])) : messages;
  }

  /**
   * A mailbox's messages, read with the person's own token (`me`) or the app's (`users/<mailbox>`):
   * one, a filtered list, their attachments, and the inbox's changes since a delta token.
   */
  function mailRoute(mailbox: string, request: Request, path: string[]): Response {
    const messages = mailOf(mailbox);
    if (path[0] === "mailFolders") return inboxDelta(mailbox, messages, request);
    const [, id, child, attachmentId, raw] = path;
    if (!id) {
      // `$expand=attachments(...)` lists each message's attachments, without their bytes.
      const expand = new URL(request.url).searchParams.get("$expand")?.startsWith("attachments");
      const listed = filtered(messages, request).map((m) =>
        expand ? { ...shown(m), attachments: withoutBytes(m) } : shown(m),
      );
      return json({ value: listed });
    }
    const m = messages.find((x) => x.id === decodeURIComponent(id));
    if (!m) return error(404, "ErrorItemNotFound");
    return child === "attachments"
      ? attachmentRoute(m, request, attachmentId, raw)
      : json(shown(m));
  }

  /** The inbox's messages since a delta token, or since the filter's instant at first. */
  function inboxDelta(mailbox: string, messages: Json[], request: Request): Response {
    const token = new URL(request.url).searchParams.get("$deltatoken");
    const sorted = [...messages].sort((a, b) =>
      byCodeUnit(String(a.receivedDateTime), String(b.receivedDateTime)),
    );
    const fresh = token === null ? filtered(sorted, request) : sorted.slice(Number(token));
    return json({
      value: fresh.map(shown),
      "@odata.deltaLink": `${options.base}/graph/v1.0/users/${encodeURIComponent(mailbox)}/mailFolders/inbox/messages/delta?$deltatoken=${sorted.length}`,
    });
  }

  const withoutBytes = (m: Json) =>
    ((m.attachments as Json[] | undefined) ?? []).map(({ contentBytes: _, ...a }) => a);

  /**
   * A message's attachments without their bytes, or one: with its base64 `contentBytes`, without
   * them where `$select` leaves them out, or its raw bytes at `$value` (attachment-get, example 6).
   */
  function attachmentRoute(
    m: Json,
    request: Request,
    attachmentId: string | undefined,
    raw: string | undefined,
  ): Response {
    const attachments = (m.attachments as Json[] | undefined) ?? [];
    if (!attachmentId) return json({ value: withoutBytes(m) });
    const a = attachments.find((x) => x.id === decodeURIComponent(attachmentId));
    if (!a) return error(404, "ErrorItemNotFound");
    if (raw === "$value")
      return new Response(Buffer.from(String(a.contentBytes ?? ""), "base64"), {
        headers: { "content-type": String(a.contentType ?? "application/octet-stream") },
      });
    if (!new URL(request.url).searchParams.has("$select")) return json(a);
    const { contentBytes: _, ...listed } = a;
    return json(listed);
  }

  /** A list of members as Graph answers it: each an Entra user by object id. */
  const membersOf = (ids: string[] | undefined) =>
    ids
      ? json({
          value: ids.map((userId) => ({
            "@odata.type": "#microsoft.graph.aadUserConversationMember",
            userId,
            tenantId: teams.tenantId,
          })),
        })
      : error(404, "NotFound");

  /**
   * A channel's post, its replies, one reply, or a chat's message, or the members of either, read
   * with the app's token.
   */
  function teamsRoute(tenant: string, path: string[]): Response {
    if (tenant !== teams.tenantId) return error(403, "Forbidden");
    const ids = path.map((p) => decodeURIComponent(p));
    const members = membersRoute(ids);
    if (members) return members;
    if (ids[0] === "chats") {
      const chat = teams.chats.find((c) => c.chatId === ids[1]);
      const m = chat?.messages.find((x) => x.id === ids[3]);
      return m ? json(m) : error(404, "NotFound");
    }
    return channelRoute(ids);
  }

  /** `chats/{chat}/members` or `teams/{team}/channels/{channel}/members`; null for another path. */
  function membersRoute(ids: string[]): Response | null {
    if (ids[0] === "chats" && ids[2] === "members")
      return membersOf(teams.chats.find((c) => c.chatId === ids[1])?.members);
    if (ids[0] !== "teams" || ids[4] !== "members") return null;
    if (teams.forbiddenTeams.includes(ids[1] ?? "")) return error(403, "Forbidden");
    return membersOf(
      teams.channels.find((c) => c.teamId === ids[1] && c.channelId === ids[3])?.members,
    );
  }

  /** `teams/{team}/channels/{channel}/messages/{root}[/replies[/{reply}]]`. */
  function channelRoute(ids: string[]): Response {
    const [, teamId = "", , channelId, , rootId, replies, replyId] = ids;
    if (teams.forbiddenTeams.includes(teamId)) return error(403, "Forbidden");
    const channel = teams.channels.find((c) => c.teamId === teamId && c.channelId === channelId);
    const root = channel?.messages.find((x) => x.id === rootId);
    if (!root) return error(404, "NotFound");
    const { replies: all = [], ...post } = root;
    if (replies !== "replies") return json(post);
    if (!replyId) return json({ value: all });
    const reply = all.find((r) => r.id === replyId);
    return reply ? json(reply) : error(404, "NotFound");
  }

  /** What a person's own token reads: their mailbox and events, search, Teams, and files. */
  function delegatedRoute(account: string, request: Request, path: string[]) {
    const recordedAs = (list: Json[] | undefined, id: string | undefined, code: string) => {
      const found = list?.find((x) => x.id === decodeURIComponent(id ?? ""));
      return found ? json(found) : error(404, code);
    };
    const mine = search.accounts[account];
    if (path[0] === "me" && path[1] === "events")
      return recordedAs(mine?.events, path[2], "ErrorItemNotFound");
    if (path[0] === "me") return mailRoute(account, request, path.slice(1));
    if (path[0] === "search") return searchQuery(account, request);
    if (path[0] === "drives") return recordedAs(mine?.driveItems, path[3], "itemNotFound");
    if (path[0] === "teams" || path[0] === "chats") return teamsRoute(teams.tenantId, path);
    return error(404, "NotFound");
  }

  /** Every drafted chat message as a search hit's resource. */
  const chatResources = (): Json[] => [
    ...teams.channels.flatMap((c) =>
      c.messages.flatMap(({ replies = [], ...m }) =>
        [m, ...replies].map((x) => ({
          ...x,
          channelIdentity: { teamId: c.teamId, channelId: c.channelId },
        })),
      ),
    ),
    ...teams.chats.flatMap((c) => c.messages.map((m) => ({ ...m, chatId: c.chatId }))),
  ];

  /** The first words of a resource, as Graph's summary gives them when it has no highlight. */
  const snippetOf = (r: Json) =>
    String(
      (r.uniqueBody as Json | undefined)?.content ??
        (r.body as Json | undefined)?.content ??
        r.bodyPreview ??
        "",
    ).slice(0, 120);

  const bodyText = (r: Json) =>
    JSON.stringify([
      r.subject,
      r.name,
      (r.body as Json | undefined)?.content,
      (r.uniqueBody as Json | undefined)?.content,
      r.summary,
      r.bodyPreview,
    ]).toLowerCase();

  /** `/search/query` as the person: their mailbox, the drafted files and events, and Teams. */
  async function searchQuery(account: string, request: Request): Promise<Response> {
    const asked = (await request.json()) as {
      requests: { entityTypes: string[]; query: { queryString: string }; size?: number }[];
    };
    const [first] = asked.requests;
    const type = first?.entityTypes[0] ?? "";
    const mine = search.accounts[account] ?? { forbidden: [], driveItems: [], events: [] };
    if (mine.forbidden.includes(type)) return error(403, "Forbidden");
    const words = (first?.query.queryString ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const pools: Record<string, () => Json[]> = {
      message: () => mailOf(account).map(shown),
      chatMessage: chatResources,
      driveItem: () => mine.driveItems,
      event: () => mine.events,
    };
    const pool = pools[type]?.() ?? [];
    const hits = pool
      .filter((r) => words.every((w) => bodyText(r).includes(w)))
      .slice(0, first?.size ?? 25)
      .map((r, i) => {
        const { summary, ...resource } = r;
        return {
          hitId: String(r.id),
          rank: i + 1,
          summary: summary ?? snippetOf(r),
          resource: { "@odata.type": `#microsoft.graph.${type}`, ...resource },
        };
      });
    return json({
      value: [
        {
          searchTerms: words,
          hitsContainers: [{ hits, total: hits.length, moreResultsAvailable: false }],
        },
      ],
    });
  }

  /** A file is deleted. */
  const removeDriveItem = (id: string) => {
    for (const a of Object.values(search.accounts))
      a.driveItems = a.driveItems.filter((d) => d.id !== id);
  };

  /** A message arrives in a mailbox, as a forward or a copy to it would. */
  const deliverMail = (mailbox: string, message: Json) => {
    const box = mail.mailboxes[mailbox.toLowerCase()] ?? { messages: [] };
    mail.mailboxes[mailbox.toLowerCase()] = box;
    box.messages.push(message);
  };

  /** A thread is deleted from a mailbox: every message whose root is `key`. */
  const removeMail = (mailbox: string, key: string) => {
    const box = mail.mailboxes[mailbox.toLowerCase()];
    if (!box) return;
    const inThread = (m: Json) =>
      m.internetMessageId === key ||
      JSON.stringify(m.internetMessageHeaders ?? []).includes(JSON.stringify(key).slice(1, -1));
    box.messages = box.messages.filter((m) => !inThread(m));
  };

  /** A channel post or a chat message is deleted. */
  const removeTeamsMessage = (id: string) => {
    for (const c of teams.channels) c.messages = c.messages.filter((m) => m.id !== id);
    for (const c of teams.chats) c.messages = c.messages.filter((m) => m.id !== id);
  };

  /**
   * Entra's admin consent page, which an administrator of the fake's tenant passes at once: back to
   * the app with the tenant it was granted in.
   */
  function adminConsent(request: Request): Response {
    const asked = new URL(request.url).searchParams;
    const back = new URL(asked.get("redirect_uri") ?? "");
    back.searchParams.set("tenant", teams.tenantId);
    back.searchParams.set("admin_consent", "True");
    back.searchParams.set("state", asked.get("state") ?? "");
    return new Response(null, { status: 302, headers: { location: back.toString() } });
  }

  /**
   * Entra's endpoints under `/login/<tenant>/oauth2/v2.0/...`, the fake's own tenant or any work
   * account's (`organizations`), and its admin consent page; null for another path.
   */
  async function login(request: Request, parts: string[]): Promise<Response | null> {
    const [, tenant = "", version, consent, endpoint] = parts;
    const known = tenant === "organizations" || tenant === teams.tenantId;
    if (
      request.method === "GET" &&
      tenant === "organizations" &&
      version === "v2.0" &&
      consent === "adminconsent"
    )
      return adminConsent(request);
    if (request.method === "GET" && known && endpoint === "authorize") return authorize(request);
    if (request.method === "POST" && endpoint === "token") return token(request, tenant);
    return null;
  }

  /**
   * The meeting's transcript is made, as Teams makes it once the meeting ends, and every
   * subscription to it is told, as Graph tells its subscribers, with the secret each gave.
   */
  async function transcribe(meetingName: string): Promise<Response> {
    const m = recording.meetings.find((x) => x.name === meetingName);
    if (!m?.transcribesLater) return error(404, "NotFound");
    const id = b64url(`transcript-${m.name}-${m.transcripts.length + 1}`);
    m.transcripts.push({
      id,
      createdDateTime: new Date().toISOString(),
      endDateTime: new Date().toISOString(),
      vtt: m.transcribesLater,
    });
    const told: number[] = [];
    for (const s of subscriptions.values()) {
      if (!String(s.resource).includes(String(m.onlineMeeting.id))) continue;
      const body = {
        value: [
          {
            subscriptionId: s.id,
            clientState: s.clientState,
            changeType: "created",
            resource: `communications/onlineMeetings('${String(m.onlineMeeting.id)}')/transcripts('${id}')`,
            tenantId: s.tenantId,
          },
        ],
      };
      const answered = await fetch(String(s.notificationUrl), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }).catch(() => undefined);
      told.push(answered?.status ?? 0);
    }
    return json({ transcript: id, told });
  }

  /** The test's and the dev demo's own paths: make a transcript, list subscriptions. */
  async function control(request: Request, parts: string[]): Promise<Response> {
    if (request.method === "POST" && parts[1] === "transcribe") {
      const asked = (await request.json()) as Json;
      return transcribe(String(asked.meeting));
    }
    if (request.method === "GET" && parts[1] === "subscriptions")
      return json([...subscriptions.values()].map(({ clientState: _, ...s }) => s));
    // The tenant's administrator withdraws the app's consent, so the dev demo can show it.
    if (request.method === "POST" && parts[1] === "withdraw-consent") {
      unconsented.add(String(((await request.json()) as Json).tenant));
      return json({ withdrawn: true });
    }
    if (request.method === "POST" && parts[1] === "mail") {
      const asked = (await request.json()) as Json;
      deliverMail(String(asked.mailbox), asked.message as Json);
      return json({ delivered: true });
    }
    return error(404, "NotFound");
  }

  /** The join link of a drafted meeting, as Teams writes it in an invitation. */
  const joinUrl = (name: string, host = "https://teams.microsoft.com") => {
    const m = recording.meetings.find((x) => x.name === name);
    if (!m) throw new Error(`No drafted meeting ${name}.`);
    const context = JSON.stringify({ Tid: m.tenantId, Oid: m.organizerId });
    const escaped = (s: string) =>
      encodeURIComponent(s).replace(/%[0-9A-F]{2}/g, (e) => e.toLowerCase());
    return {
      tenantId: m.tenantId,
      organizerId: m.organizerId,
      joinUrl: `${host}/l/meetup-join/${escaped(m.threadId)}/0?context=${escaped(context)}`,
    };
  };

  /** Whether the fake's sign-in issued `token` to an app, in any tenant. */
  const isAppToken = (token: string) => appTokens.has(token);

  /** Where a drafted channel post is, and its link as Teams' "Copy link" writes it. */
  const teamsLink = (messageId: string, replyTo?: string) => {
    const channel = teams.channels.find((c) =>
      c.messages.some((m) => m.id === (replyTo ?? messageId)),
    );
    if (channel) {
      const q = `groupId=${channel.teamId}&tenantId=${teams.tenantId}&parentMessageId=${replyTo ?? messageId}`;
      return `${options.base}/web/l/message/${encodeURIComponent(channel.channelId)}/${messageId}?${q}`;
    }
    const chat = teams.chats.find((c) => c.messages.some((m) => m.id === messageId));
    if (!chat) throw new Error(`No drafted Teams message ${messageId}.`);
    return `${options.base}/web/l/message/${encodeURIComponent(chat.chatId)}/${messageId}?tenantId=${teams.tenantId}`;
  };

  return {
    graph,
    login,
    control,
    joinUrl,
    isAppToken,
    /** The tenant's administrator withdraws the app's consent. */
    withdrawConsent: (tenant: string) => unconsented.add(tenant),
    /** Entra answers the app's next token request with `answer`: an outage, or a refusal. */
    refuseNextToken: (answer: Response) => tokenRefusals.push(answer),
    deliverMail,
    removeMail,
    removeTeamsMessage,
    removeDriveItem,
    teamsLink,
    teamsTenantId: teams.tenantId,
    oidOf,
    outlookLink: (id: string) => `${FAKE_OUTLOOK_WEB}/mail/inbox/id/${encodeURIComponent(id)}`,
  };
}

export type FakeGraph = ReturnType<typeof fakeGraph>;
