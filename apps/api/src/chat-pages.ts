import type { Context } from "hono";
import { html } from "hono/html";
import { lead, notice, page } from "./pages.ts";
import * as ui from "./styles/classes.gen.ts";

/**
 * The page a Connect button on a Teams or Slack card opens (ADR 0014, core 2): sign in to OfRecord,
 * then confirm the account, which then decides as the person on approval cards. No script; the
 * confirm is a form post back to the same address. The account is named as the platform named it,
 * and the page says plainly what connecting it lets it do, since a link someone else sent could
 * connect their account to you.
 */
type Platform = "teams" | "slack";
const names: Record<Platform, string> = { teams: "Teams", slack: "Slack" };
const titleOf = (platform: Platform) => `Connect your ${names[platform]} account`;

/** The account as the page names it: the platform's name for it, or that it is such an account. */
const account = (platform: Platform, name: string | null) =>
  name ? `the ${names[platform]} account ${name}` : `this ${names[platform]} account`;

/** Not signed in: what the link is for, and sign-in, back to this page. */
export function connectSignInPage(
  c: Context,
  input: { platform: Platform; path: string; name: string | null; askOrganization: boolean },
) {
  const title = titleOf(input.platform);
  return page(
    c,
    200,
    title,
    lead(
      title,
      html`<p class="text-pretty">Sign in to OfRecord to connect ${account(input.platform, input.name)}.</p>
<form method="get" action="/auth/sign-in" class="flex flex-col gap-4">
<input type="hidden" name="return_to" value="${input.path}">
${
  input.askOrganization
    ? html`<div class="flex flex-col gap-2"><label for="organization" class="${ui.label}">Organization</label>
<input id="organization" type="text" name="organization" required data-size="touch" class="${ui.input}"></div>`
    : ""
}
<button type="submit" class="${ui.button}">Sign in to connect</button>
</form>`,
    ),
  );
}

/** Signed in: whose account becomes whose, what that lets it do, and the confirm. */
export function connectConfirmPage(
  c: Context,
  input: {
    platform: Platform;
    path: string;
    name: string | null;
    member: string;
    confirmation: string;
  },
) {
  const title = titleOf(input.platform);
  return page(
    c,
    200,
    title,
    lead(
      title,
      html`<p class="text-pretty">Connect ${account(input.platform, input.name)} to OfRecord as ${input.member}?</p>
<p class="text-pretty">${input.confirmation}</p>
<p class="text-sm text-pretty text-muted-foreground">Only connect an account that is yours. If someone sent you this link, close this page.</p>
<form method="post" action="${input.path}" class="flex flex-col"><button type="submit" class="${ui.button}">Connect</button></form>`,
    ),
  );
}

/** The account is connected. */
export const connectedPage = (c: Context, platform: Platform, name: string | null) =>
  notice(
    c,
    200,
    `${names[platform]} account connected`,
    `Approval cards that need you now come to ${account(platform, name)}. You can close this page.`,
  );

/** A link that does not connect, with why, and the way to a new one. */
export const connectRefusedPage = (c: Context, status: 400 | 404 | 409 | 410, why: string) =>
  notice(c, status, "Not connected", why);

/**
 * A return from Slack that did nothing, with the service's reason and the way back to the settings
 * page it started from. The reason is shown here, never carried back in an address.
 */
export const slackRefusedPage = (
  c: Context,
  input: { kind: "install" | "sign-in"; why: string; back: string },
) =>
  notice(
    c,
    400,
    input.kind === "install" ? "Slack not added" : "Slack not connected",
    input.why,
    html`<a href="${input.back}" class="${ui.buttonOutline}">Back to settings</a>`,
  );
