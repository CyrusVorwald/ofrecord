import type { Context } from "hono";
import { html } from "hono/html";
import { lead, notice, page } from "./pages.ts";
import * as ui from "./styles/classes.gen.ts";

/**
 * The page a Connect button on a Teams card opens (ADR 0018, core 2): sign in to OfRecord, then
 * confirm the account, which then decides as the person on approval cards. No script; the confirm
 * is a form post back to the same address. The account is named as Teams named it, and the page
 * says plainly what connecting it lets it do, since a link someone else sent could connect their
 * account to you.
 */
const TITLE = "Connect your Teams account";

/** The account as the page names it: Teams' name for it, or that it is a Teams account. */
const account = (name: string | null) =>
  name ? `the Teams account ${name}` : "this Teams account";

/** Not signed in: what the link is for, and sign-in, back to this page. */
export function connectSignInPage(
  c: Context,
  input: { path: string; name: string | null; askOrganization: boolean },
) {
  return page(
    c,
    200,
    TITLE,
    lead(
      TITLE,
      html`<p class="text-pretty">Sign in to OfRecord to connect ${account(input.name)}.</p>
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
  input: { path: string; name: string | null; member: string; confirmation: string },
) {
  return page(
    c,
    200,
    TITLE,
    lead(
      TITLE,
      html`<p class="text-pretty">Connect ${account(input.name)} to OfRecord as ${input.member}?</p>
<p class="text-pretty">${input.confirmation}</p>
<p class="text-sm text-pretty text-muted-foreground">Only connect an account that is yours. If someone sent you this link, close this page.</p>
<form method="post" action="${input.path}" class="flex flex-col"><button type="submit" class="${ui.button}">Connect</button></form>`,
    ),
  );
}

/** The account is connected. */
export const connectedPage = (c: Context, name: string | null) =>
  notice(
    c,
    200,
    "Teams account connected",
    `Approval cards that need you now come to ${account(name)}. You can close this page.`,
  );

/** A link that does not connect, with why, and the way to a new one. */
export const connectRefusedPage = (c: Context, status: 400 | 404 | 409 | 410, why: string) =>
  notice(c, status, "Not connected", why);
