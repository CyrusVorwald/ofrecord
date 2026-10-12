import { type ChatPort, isPortError } from "@ofrecord/ports";
import { connectChatIdentity } from "@ofrecord/schemas/contracts/chat";
import { isServiceError, type Service } from "@ofrecord/service";
import type { Context, Env, Hono } from "hono";
import { callerFrom } from "./caller.ts";
import {
  connectConfirmPage,
  connectedPage,
  connectRefusedPage,
  connectSignInPage,
} from "./chat-pages.ts";
import { TEAMS_MESSAGES_PATH } from "./profile.ts";

/**
 * Approval cards in Teams (ADR 0018, section 5; docs/api-surface.md, Approval cards). Two surfaces
 * outside `/api`, as the emailed pages are: the bot's messaging endpoint, which Teams posts every
 * activity to, and the page a Connect button opens. Every post to the endpoint is verified by the
 * adapter before its body is read, and a request that is not is refused with 401 and a line in
 * the process log, since no Organization can be known from it. A press is answered inside Teams'
 * five seconds: the service records it and queues its decision before the answer goes.
 */
export interface ChatDeps {
  service: Service;
  chat: ChatPort | undefined;
  /** The Organization a sign-in falls back to, so the Connect page asks for one only without it. */
  defaultOrganizationSlug: string | undefined;
}

const CONNECT = "/chat/connect/:token";

export function bindChat(app: Hono<Env>, deps: ChatDeps): void {
  const { service, chat } = deps;

  app.post(TEAMS_MESSAGES_PATH, async (c) => {
    if (!chat) return c.json({ error: { code: "not_found" } }, 404);
    let inbound: Awaited<ReturnType<ChatPort["receive"]>>;
    try {
      inbound = await chat.receive({
        authorization: c.req.header("authorization"),
        body: await c.req.text(),
      });
    } catch (error) {
      if (isPortError(error, "invalid_token")) {
        console.warn(
          JSON.stringify({
            event: "chat.refused",
            request_id: c.get("requestId"),
            reason: error.message,
          }),
        );
        return c.json({ error: { code: "unauthorized" } }, 401);
      }
      if (isPortError(error, "invalid_input"))
        return c.json({ error: { code: "bad_request" } }, 400);
      throw error;
    }
    const card = await service.chat.receive(inbound);
    if (!card) return c.body(null, 200);
    const answered = chat.answer(card);
    return c.json(answered.body, answered.status as 200);
  });

  const connectPath = (c: Context) => `/chat/connect/${c.req.param("token")}`;

  /** What the token names, or the page that says why it does not connect. */
  async function opened(c: Context) {
    const token = c.req.param("token") ?? "";
    const named = chat
      ? await service.chat.connecting(token)
      : { ok: false as const, reason: "invalid" as const };
    if (named.ok) return { token, named };
    return {
      refused: connectRefusedPage(
        c,
        named.reason === "expired" ? 410 : 404,
        named.reason === "expired"
          ? "This connect link has expired. It works for 10 minutes. Choose Connect in Teams again."
          : "This connect link is not valid. Choose Connect in Teams again.",
      ),
    };
  }

  app.get(CONNECT, async (c) => {
    const found = await opened(c);
    if ("refused" in found) return found.refused;
    const caller = await callerFrom(c, deps);
    const path = connectPath(c);
    if (!caller)
      return connectSignInPage(c, {
        path,
        name: found.named.name,
        askOrganization: !deps.defaultOrganizationSlug,
      });
    return connectConfirmPage(c, {
      path,
      name: found.named.name,
      member: caller.actor.displayName,
      confirmation: connectChatIdentity.confirmation,
    });
  });

  app.post(CONNECT, async (c) => {
    const found = await opened(c);
    if ("refused" in found) return found.refused;
    const caller = await callerFrom(c, deps);
    if (!caller) return c.redirect(connectPath(c), 303);
    try {
      await service.execute("connect-chat-identity", caller, { token: found.token });
    } catch (error) {
      if (!isServiceError(error) || error.status >= 500) throw error;
      return connectRefusedPage(c, error.status === 409 ? 409 : 400, error.message);
    }
    return connectedPage(c, found.named.name);
  });
}
