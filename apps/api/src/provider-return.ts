import type { ServiceError } from "@ofrecord/service";
import type { Context, Env, Hono } from "hono";
import { type Caller, type CallerDeps, callerFrom, refusalOf } from "./caller.ts";

/** The web app's Organization settings, where the Microsoft tenant and Slack's workspace are. */
export const ORGANIZATION_SETTINGS = "/settings/organization";

/**
 * A provider's return to the person who began connecting there (calendars, mailboxes, the
 * Microsoft tenant, Slack; quality api B-10): under their own session, what the provider sent
 * handed to `finish`, and back to the page the trip began on, saying how it went. Without a
 * session, the person signs in and comes back to that page, saying the trip did not finish when
 * the provider sent something; nothing is done on such a return.
 */
export interface ProviderReturn<Input, Finished> {
  /** The page the trip began on, which the return goes back to. */
  page: (c: Context) => string;
  /** What the provider sent back, or none when the person cancelled or declined there. */
  read: (c: Context) => Input | undefined;
  /** Finishes under the person's session. */
  finish: (caller: Caller, input: Input) => Promise<Finished>;
  /** Where to go once finished: the page's address saying so, or where `finish` sent the person. */
  done: (page: string, finished: Finished) => string;
  /** The page's address after a cancel or a decline. */
  cancelled: (page: string) => string;
  /**
   * The page's address once signed in, when a return without a session dropped what the provider
   * sent, so the trip must begin again; the page alone when not given.
   */
  unfinished?: (page: string) => string;
  /** The answer to a refusal the service gave. */
  refused: (c: Context, page: string, error: ServiceError) => Response | Promise<Response>;
}

/** The code and state an OAuth provider returns with; neither, when the person cancelled. */
export function codeAndState(c: Context): { code: string; state: string } | undefined {
  const code = c.req.query("code");
  const state = c.req.query("state");
  return code && state ? { code, state } : undefined;
}

export function providerReturn<Input, Finished>(
  app: Hono<Env>,
  deps: CallerDeps,
  path: string,
  at: ProviderReturn<Input, Finished>,
): void {
  app.get(path, async (c) => {
    const page = at.page(c);
    const caller = await callerFrom(c, deps);
    const input = at.read(c);
    if (!caller) {
      const back = input && at.unfinished ? at.unfinished(page) : page;
      return c.redirect(`/auth/sign-in?return_to=${encodeURIComponent(back)}`, 302);
    }
    if (!input) return c.redirect(at.cancelled(page), 302);
    try {
      return c.redirect(at.done(page, await at.finish(caller, input)), 302);
    } catch (error) {
      return at.refused(c, page, refusalOf(error));
    }
  });
}
