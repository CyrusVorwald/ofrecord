import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

/**
 * Microsoft Graph's side of Teams meetings and Outlook calendars for development and tests, served
 * by the fake Teams (`fake.ts`) under its `graph` and `login` paths. It answers from recorded
 * responses (`recorded-graph/`): the online meetings a join link names, their transcripts (with a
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

const recorded = (file: string) => new URL(`./recorded-graph/${file}`, import.meta.url);

/** The recording, read afresh, so each fake starts from it. */
const graphRecording = (): Recording =>
  JSON.parse(readFileSync(recorded("recording.json"), "utf8")) as Recording;

const vtt = (file: string) => readFileSync(recorded(file), "utf8");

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
  /** App tokens by the tenant they were issued in; delegated tokens by account. */
  const appTokens = new Map<string, string>();
  const delegated = new Map<string, string>();
  const refreshes = new Map<string, string>();
  const codes = new Map<string, { challenge: string; redirectUri: string; account: string }>();
  const subscriptions = new Map<string, Json & { tenantId: string; clientState: string }>();

  const meetingByThread = (tenantId: string, organizerId: string, thread: string) =>
    recording.meetings.find(
      (m) => m.tenantId === tenantId && m.organizerId === organizerId && m.threadId === thread,
    );
  const meetingById = (tenantId: string, id: string) =>
    recording.meetings.find((m) => m.tenantId === tenantId && m.onlineMeeting.id === id);
  const bearer = (request: Request) =>
    (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");

  /** Entra's token endpoint: client credentials for a tenant, or a work account's code and refresh. */
  async function token(request: Request, tenant: string): Promise<Response> {
    const form = new URLSearchParams(await request.text());
    const grant = form.get("grant_type");
    if (grant === "client_credentials") {
      const access = `fake-${randomUUID()}`;
      appTokens.set(access, tenant);
      return json({ token_type: "Bearer", access_token: access, expires_in: 3600 });
    }
    if (tenant !== "organizations") return error(400, "unsupported_grant_type");
    const account = grantAccount(form);
    if (!account) return json({ error: "invalid_grant" }, 400);
    const access = `user-${randomUUID()}`;
    const refresh = `refresh-${randomUUID()}`;
    delegated.set(access, account);
    refreshes.set(refresh, account);
    return json({
      token_type: "Bearer",
      access_token: access,
      refresh_token: refresh,
      expires_in: 3600,
      scope: "openid email offline_access Calendars.Read",
      id_token: idToken({ email: account, preferred_username: account }),
    });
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

  /** `users/{organizer}/onlineMeetings...` as the tenant's app reads it. */
  function onlineMeetings(tenant: string, request: Request, parts: string[]): Response {
    const [, organizerId = "", , id, child, ...rest] = parts;
    if (!id) return byJoinUrl(tenant, organizerId, request);
    const m = meetingById(tenant, decodeURIComponent(id));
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
    if (options.validateEndpoints) {
      const challenge = `Validation: ${randomUUID()}`;
      const url = new URL(String(asked.notificationUrl));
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
    const tenant = appTokens.get(bearer(request));
    if (!tenant) return error(401, "InvalidAuthenticationToken");
    return appRoute(tenant, request, path);
  }

  function appRoute(tenant: string, request: Request, path: string[]) {
    if (path[0] === "users" && path[2] === "onlineMeetings")
      return onlineMeetings(tenant, request, path);
    if (path[0] === "copilot") return aiInsights(tenant, path.slice(1));
    if (path[0] !== "subscriptions") return error(404, "NotFound");
    if (request.method === "POST") return subscribe(tenant, request);
    return subscription(tenant, request, decodeURIComponent(path[1] ?? ""));
  }

  /** Entra's endpoints under `/login/<tenant>/oauth2/v2.0/...`; null for another path. */
  async function login(request: Request, parts: string[]): Promise<Response | null> {
    const [, tenant = "", , , endpoint] = parts;
    if (request.method === "GET" && tenant === "organizations" && endpoint === "authorize")
      return authorize(request);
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
    return error(404, "NotFound");
  }

  /** The join link of a recorded meeting, as Teams writes it in an invitation. */
  const joinUrl = (name: string, host = "https://teams.microsoft.com") => {
    const m = recording.meetings.find((x) => x.name === name);
    if (!m) throw new Error(`No recorded meeting ${name}.`);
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

  return { graph, login, control, joinUrl, isAppToken };
}

export type FakeGraph = ReturnType<typeof fakeGraph>;
