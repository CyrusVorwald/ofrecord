import {
  type ChatAnswer,
  type ChatInbound,
  type ChatPlatform,
  type ChatPort,
  type ChatPorts,
  isPortError,
} from "@ofrecord/ports";
import { ChatIdentityRow } from "@ofrecord/schemas";
import { connectChatIdentity } from "@ofrecord/schemas/contracts/chat";
import { isServiceError, SESSION_TTL_SECONDS, type Service } from "@ofrecord/service";
import type { Context, Env, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { callerFrom, cookieAt, SESSION_COOKIE, secure, WEB_CHANNEL } from "./caller.ts";
import {
  connectCodePage,
  connectConfirmPage,
  connectedPage,
  connectRefusedPage,
  connectSignInPage,
  slackRefusedPage,
} from "./chat-pages.ts";
import {
  SLACK_ACTIONS_PATH,
  SLACK_EVENTS_PATH,
  TEAMS_MESSAGES_PATH,
  type TeamsApp,
} from "./profile.ts";
import { TEAMS_APP_PATH, teamsAppPackage } from "./teams-app.ts";

/**
 * Approval cards in Teams and Slack (ADR 0014, section 4; docs/api-surface.md, Approval cards).
 * Surfaces outside `/api`, as the emailed pages are: each platform's endpoint it posts to (Teams'
 * messaging endpoint, Slack's Interactivity URL), the page a Connect button opens, and Slack's two
 * browser sign-ins, Add to Slack and Sign in with Slack, with their returns. Every post to an
 * endpoint is verified by the adapter before its body is read, and a request that is not is refused
 * with 401 and a line in the process log, since no Organization can be known from it. A press is
 * answered inside the platform's deadline (Teams' five seconds, Slack's three): the service records
 * it and queues its decision before the answer goes, and for Slack the card it then shows goes
 * through the press's response URL after the answer.
 */
export interface ChatDeps {
  service: Service;
  chat: ChatPorts | undefined;
  /** The Organization a sign-in falls back to, so the Connect page asks for one only without it. */
  defaultOrganizationSlug: string | undefined;
  /** The Teams app the deployment's package describes, where the profile selects Teams. */
  teamsApp?: TeamsApp | undefined;
  publicUrl: string;
}

const CONNECT = "/chat/connect/:token";
/** The most a platform's post may hold: Slack's payload carries the message it was pressed on. */
const CHAT_BODY_LIMIT = 256 * 1024;

/** Where the web app's Notifications and Organization settings are, which Slack's returns lead back to. */
const NOTIFICATIONS = "/settings/notifications";
const ORGANIZATION = "/settings/organization";
/**
 * The integrations directory, which a Slack trip started from it returns to (wave 7, slice C). The
 * start's `from=integrations` is kept for the return in a cookie on the return's own path: a name
 * from this one list, never an address, so nothing a request says can send the return elsewhere.
 */
const INTEGRATIONS = "/settings/integrations";
const BACK_COOKIE = "ofrecord_slack_back";

/** A request's headers by lower-case name, as the port reads them; `Headers` names them so already. */
const headersOf = (c: Context): Record<string, string> => Object.fromEntries(c.req.raw.headers);

/**
 * Work that goes on after the request was answered, which its access line cannot carry: a reply,
 * a preview, or a preview skipped. A refusal inside the request is the access line's note instead.
 */
const afterResponse = (c: Context, event: string, reason: string) =>
  console.warn(JSON.stringify({ event, request_id: c.get("requestId"), reason }));

/**
 * What a post to a platform's endpoint asks, once the adapter verified it; or the refusal: 401 for
 * one it could not verify, its reason the access line's note, and 400 for a verified body the platform does not send.
 */
async function readInbound(c: Context, port: ChatPort): Promise<ChatInbound | Response> {
  try {
    return await port.receive({ headers: headersOf(c), body: await c.req.text() });
  } catch (error) {
    if (isPortError(error, "invalid_token")) {
      c.set("accessNote", `chat.refused: ${error.message}`);
      return c.json({ error: { code: "unauthorized" } }, 401);
    }
    if (isPortError(error, "invalid_input")) return c.json({ error: { code: "bad_request" } }, 400);
    throw error;
  }
}

/** The HTTP answer: Teams' invoke answer as JSON, or Slack's empty body. */
const sendAnswer = (c: Context, answered: ChatAnswer) =>
  typeof answered.body === "string"
    ? c.body(answered.body, answered.status as 200)
    : c.json(answered.body, answered.status as 200);

/**
 * Sends an answer the platform takes out of band (Slack's response URL), after the HTTP answer,
 * then lets the service draw the copy again if it settled before the reply landed. A reply that
 * fails is logged, and the decision's own rewrite still reaches the copy.
 */
function replyAfter(
  c: Context,
  service: Service,
  answered: ChatAnswer,
  pressed: Extract<ChatInbound, { kind: "action" }>,
): void {
  if (!answered.reply) return;
  void answered
    .reply((reason) => afterResponse(c, "chat.reply_failed", reason))
    .then(() => service.chat.afterReply(pressed))
    .catch((error: unknown) => afterResponse(c, "chat.reply_failed", String(error)));
}

/**
 * Slack takes the card through the press's response URL: the press is recorded before the answer,
 * and the card drawn after it, so drawing never runs into Slack's three seconds.
 */
async function answerFirst(
  c: Context,
  service: Service,
  port: ChatPort,
  read: Extract<ChatInbound, { kind: "action" }>,
): Promise<Response> {
  const draw = await service.chat.receiveThenDraw(port.platform, read);
  void draw()
    .then((card) => card && replyAfter(c, service, port.answer(card, read), read))
    .catch((error: unknown) => afterResponse(c, "chat.reply_failed", String(error)));
  return c.body(null, 200);
}

/**
 * A pasted link (wave 7, CMP-7): its previews, or the offer to connect, drawn by the service and
 * answered in the HTTP answer (Teams) or, where the platform takes them out of band (Slack's
 * `chat.unfurl`), after an empty 200, so drawing never runs into Slack's three seconds. Nothing to
 * show is an empty answer.
 */
async function answerLink(
  c: Context,
  service: Service,
  port: ChatPort,
  link: Extract<ChatInbound, { kind: "link" }>,
): Promise<Response> {
  const unfurl = port.unfurl?.bind(port);
  if (!unfurl) return c.body(null, 200);
  const drawn = () => service.chat.unfurl(port.platform, link);
  if (link.later) {
    // A few previews are drawn at once; past them a link goes unpreviewed, which changes nothing (N3).
    if (unfurling >= UNFURLS_AT_ONCE) {
      afterResponse(c, "chat.unfurl_skipped", "too many previews at once");
      return c.body(null, 200);
    }
    unfurling += 1;
    void drawn()
      .then((said) => said && unfurl(link, said.answer, said.access).reply?.(logTo(c)))
      .catch((error: unknown) => afterResponse(c, "chat.unfurl_failed", String(error)))
      .finally(() => {
        unfurling -= 1;
      });
    return c.body(null, 200);
  }
  const said = await drawn();
  return said ? sendAnswer(c, unfurl(link, said.answer, said.access)) : c.body(null, 200);
}

/** How many previews Slack takes out of band are drawn at once, and how many are now. */
const UNFURLS_AT_ONCE = 8;
let unfurling = 0;

const logTo = (c: Context) => (reason: string) => afterResponse(c, "chat.unfurl_failed", reason);

/** A verified request answered: a press Slack replies to out of band first, anything else at once. */
async function answerInbound(
  c: Context,
  service: Service,
  port: ChatPort,
  read: ChatInbound,
): Promise<Response> {
  // Slack's check of its Events URL, answered with its challenge.
  if (read.kind === "handshake") return c.json(read.answer as object, 200);
  if (read.kind === "link") return answerLink(c, service, port, read);
  if (read.kind === "action" && read.replyUrl) return answerFirst(c, service, port, read);
  const card = await service.chat.receive(port.platform, read);
  if (!card) return c.body(null, 200);
  if (read.kind !== "action") return sendAnswer(c, port.answer(card));
  const answered = port.answer(card, read);
  replyAfter(c, service, answered, read);
  return sendAnswer(c, answered);
}

export function bindChat(app: Hono<Env>, deps: ChatDeps): void {
  const { service, chat } = deps;

  /** A platform's endpoint: verified, read, answered within its deadline, and replied to after. */
  const endpoint = (platform: ChatPlatform, path: string) =>
    app.post(path, bodyLimit({ maxSize: CHAT_BODY_LIMIT }), async (c) => {
      const port = chat?.[platform];
      if (!port?.inbound) return c.json({ error: { code: "not_found" } }, 404);
      const read = await readInbound(c, port);
      if (read instanceof Response) return read;
      return answerInbound(c, service, port, read);
    });
  endpoint("teams", TEAMS_MESSAGES_PATH);
  endpoint("slack", SLACK_ACTIONS_PATH);
  endpoint("slack", SLACK_EVENTS_PATH);

  const connectPath = (c: Context) => `/chat/connect/${c.req.param("token")}`;

  /** What the token names, or the page that says why it does not connect. */
  async function opened(c: Context, organizationId?: string) {
    const token = c.req.param("token") ?? "";
    const named = chat
      ? await service.chat.connecting(token, organizationId)
      : {
          ok: false as const,
          reason: "invalid" as const,
          message: "This connect link is not valid.",
        };
    if (named.ok) return { token, named };
    return {
      refused: connectRefusedPage(c, named.reason === "expired" ? 410 : 404, named.message),
    };
  }

  /** A refusal the service gave, as the page that says why; anything else is the server's. */
  const refusedBy = (c: Context, error: unknown) => {
    if (!isServiceError(error) || error.status >= 500) throw error;
    return connectRefusedPage(c, error.status === 409 ? 409 : 400, error.message);
  };

  app.get(CONNECT, async (c) => {
    const caller = await callerFrom(c, deps);
    const found = await opened(c, caller?.session.organizationId);
    if ("refused" in found) return found.refused;
    const path = connectPath(c);
    const { platform, name, workspace } = found.named;
    if (!caller)
      return connectSignInPage(c, {
        platform,
        path,
        name,
        askOrganization: !deps.defaultOrganizationSlug,
      });
    return connectConfirmPage(c, {
      platform,
      path,
      name,
      workspace,
      member: caller.actor.displayName,
      confirmation: connectChatIdentity.confirmation,
    });
  });

  // The confirm: Slack signs the person in to prove the account; Teams is sent a code to give back.
  app.post(CONNECT, async (c) => {
    const found = await opened(c);
    if ("refused" in found) return found.refused;
    const caller = await callerFrom(c, deps);
    if (!caller) return c.redirect(connectPath(c), 303);
    try {
      const confirmed = await service.chat.confirmConnect(caller, found.token);
      if (confirmed.kind === "slack") return c.redirect(confirmed.url, 303);
      return connectCodePage(c, {
        platform: confirmed.platform,
        path: `${connectPath(c)}/code`,
        name: confirmed.name,
        pending: confirmed.pending,
      });
    } catch (error) {
      return refusedBy(c, error);
    }
  });

  app.post(`${CONNECT}/code`, async (c) => {
    const caller = await callerFrom(c, deps);
    if (!caller) return c.redirect(connectPath(c), 303);
    const form: Record<string, unknown> = await c.req.parseBody().catch(() => ({}));
    const pending = typeof form.pending === "string" ? form.pending : "";
    const code = typeof form.code === "string" ? form.code.trim() : "";
    try {
      const connected = await service.execute("connect-chat-identity", caller, {
        token: pending,
        code,
      });
      const row = ChatIdentityRow.parse(connected.body);
      return connectedPage(c, row.platform, row.display_name);
    } catch (error) {
      return refusedBy(c, error);
    }
  });

  bindSlackSignIns(app, deps);
  bindTeamsTab(app, deps);
}

/**
 * OfRecord in Teams (ADR 0014, Boundary installs): the app package an administrator uploads, and
 * the tab's sign-in. The tab's page posts the token Teams single sign-on gave it to
 * `POST /auth/teams`; the adapter verifies it for the app and its tenant, the service finds the
 * Member whose sign-in through that tenant recorded the same tenant and object id, and the answer
 * sets the session cookie the tab's frame keeps: `SameSite=None` and `Partitioned`, so a browser
 * holds it for Teams' frame alone, apart from the session OfRecord's own tab keeps.
 */
function bindTeamsTab(app: Hono<Env>, deps: ChatDeps): void {
  app.get(TEAMS_APP_PATH, (c) => {
    if (!deps.teamsApp) return c.json({ error: { code: "not_found" } }, 404);
    return c.body(new Uint8Array(teamsAppPackage(deps.teamsApp, deps.publicUrl)), 200, {
      "content-type": "application/zip",
      "content-disposition": 'attachment; filename="ofrecord-teams.zip"',
    });
  });

  app.post("/auth/teams", async (c) => {
    const tab = deps.chat?.teams?.tab;
    if (!tab) return c.json({ error: { code: "not_found" } }, 404);
    const asked = await tabRequest(c, deps.defaultOrganizationSlug);
    if (!asked) return c.json({ error: { code: "bad_request" } }, 400);
    const person = await tab.signIn(asked.token).catch((error: unknown) => {
      if (!isPortError(error, "invalid_token")) throw error;
      c.set("accessNote", `teams.tab_refused: ${error.message}`);
      return undefined;
    });
    if (!person) return c.json({ error: { code: "unauthorized" } }, 401);
    try {
      const signedIn = await deps.service.signInFromTeamsTab({
        organizationSlug: asked.organizationSlug,
        tenantId: person.tenantId,
        objectId: person.userId,
      });
      const created = await deps.service.sessions.create({ signedIn, channel: WEB_CHANNEL });
      setCookie(c, SESSION_COOKIE, created.token, {
        ...cookieAt(secure(deps.publicUrl), "/"),
        ...TAB_COOKIE,
      });
      return c.body(null, 204);
    } catch (error) {
      if (!isServiceError(error) || error.status >= 500) throw error;
      return c.json({ error: { code: "not_found", message: error.message } }, 404);
    }
  });
}

/**
 * The tab's session cookie: Teams' frame alone keeps it, as a third-party cookie partitioned by
 * Teams, `Secure` even in development, and `__Host-` on HTTPS as the session cookie is.
 */
const TAB_COOKIE = {
  httpOnly: true,
  sameSite: "None",
  secure: true,
  partitioned: true,
  path: "/",
  maxAge: SESSION_TTL_SECONDS,
} as const;

/** The token the tab posted, and the Organization: the one it names, or the deployment's. */
async function tabRequest(c: Context, fallback: string | undefined) {
  const read = TabRequest.safeParse(await c.req.json().catch(() => null));
  if (!read.success) return undefined;
  const organizationSlug = read.data.organization ?? fallback;
  return organizationSlug ? { token: read.data.token, organizationSlug } : undefined;
}

/** What the tab's page posts, parsed at the edge (static review S4). */
const TabRequest = z.object({
  token: z.string().min(1).max(20_000),
  organization: z.string().min(1).max(100).optional(),
});

/** A Slack trip's start and return, and the settings page it belongs to. */
interface SlackTrip {
  start: string;
  back: string;
  page: string;
}

const fromDirectory = (c: Context) => c.req.query("from") === "integrations";

/** The start's own address, `from` kept, for a sign-in to come back to. */
const startOf = (c: Context, at: SlackTrip) =>
  fromDirectory(c) ? `${at.start}?from=integrations` : at.start;

/** A start from the integrations directory, kept for the return on its own path for 15 minutes. */
function keepStart(c: Context, at: SlackTrip, publicUrl: string) {
  if (!fromDirectory(c)) return;
  setCookie(c, BACK_COOKIE, "integrations", {
    httpOnly: true,
    sameSite: "Lax",
    maxAge: 15 * 60,
    ...cookieAt(secure(publicUrl), at.back),
  });
}

/** Where the return goes: the directory when the trip started there, else its own page; forgotten once read. */
function returnPage(c: Context, at: SlackTrip, publicUrl: string): string {
  const cookie = cookieAt(secure(publicUrl), at.back);
  const page = getCookie(c, BACK_COOKIE, cookie.prefix) === "integrations" ? INTEGRATIONS : at.page;
  deleteCookie(c, BACK_COOKIE, cookie);
  return page;
}

/**
 * Slack's browser sign-ins, each started from settings by a signed-in person and returned to with
 * a code and the state OfRecord sealed: Add to Slack for an administrator, which adds the
 * workspace, and Sign in with Slack, which connects the person's own account. Each goes back to the
 * settings page it started from, which then shows the workspace or the account; a refusal is a
 * page saying why, since a reason carried back in an address could be anyone's words. Nothing is
 * done on a return without a session, and a return Slack says was cancelled changes nothing.
 */
function bindSlackSignIns(app: Hono<Env>, deps: ChatDeps): void {
  const { service } = deps;
  // Each return says how it went in the page's address, which the page says once (wave 7, SA-12).
  const kinds = {
    install: {
      start: "/chat/slack/install",
      back: "/chat/slack/installed",
      page: ORGANIZATION,
      done: "added",
    },
    "sign-in": {
      start: "/chat/slack/connect",
      back: "/chat/slack/connected",
      page: NOTIFICATIONS,
      done: "connected",
    },
  } as const;

  const finish = (
    kind: keyof typeof kinds,
    caller: NonNullable<Awaited<ReturnType<typeof callerFrom>>>,
    input: { code: string; state: string },
  ) =>
    kind === "install"
      ? service.execute("add-chat-workspace", caller, { platform: "slack", ...input })
      : service.chat.slackSignedIn(caller, input);

  for (const [kind, at] of Object.entries(kinds) as [
    keyof typeof kinds,
    (typeof kinds)[keyof typeof kinds],
  ][]) {
    app.get(at.start, async (c) => {
      if (!deps.chat?.slack) return c.json({ error: { code: "not_found" } }, 404);
      const caller = await callerFrom(c, deps);
      if (!caller)
        return c.redirect(`/auth/sign-in?return_to=${encodeURIComponent(startOf(c, at))}`, 302);
      keepStart(c, at, deps.publicUrl);
      try {
        return c.redirect(await service.chat.slackAuthorizeUrl(caller, kind), 302);
      } catch (error) {
        if (!isServiceError(error) || error.status >= 500) throw error;
        return slackRefusedPage(c, { kind, why: error.message, back: at.page });
      }
    });

    app.get(at.back, async (c) => {
      const page = returnPage(c, at, deps.publicUrl);
      const caller = await callerFrom(c, deps);
      const code = c.req.query("code");
      const state = c.req.query("state");
      if (!caller) return c.redirect(page, 302);
      // Slack sends an `error` instead of a code when the person cancelled.
      if (!code || !state) return c.redirect(`${page}?slack=cancelled`, 302);
      try {
        await finish(kind, caller, { code, state });
      } catch (error) {
        if (!isServiceError(error) || error.status >= 500) throw error;
        return slackRefusedPage(c, { kind, why: error.message, back: page });
      }
      return c.redirect(`${page}?slack=${at.done}`, 302);
    });
  }
}
