import { type ChatPlatform, chatPlatformNames } from "@ofrecord/schemas/lists";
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
const titleOf = (platform: ChatPlatform) => `Connect your ${chatPlatformNames[platform]} account`;

/** The account as the page names it: the platform's name for it, or that it is such an account. */
const account = (platform: ChatPlatform, name: string | null) =>
  name
    ? `the ${chatPlatformNames[platform]} account ${name}`
    : `this ${chatPlatformNames[platform]} account`;

/** Not signed in: what the link is for, and sign-in, back to this page. */
export function connectSignInPage(
  c: Context,
  input: { platform: ChatPlatform; path: string; name: string | null; askOrganization: boolean },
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

/** How the platform proves the account is the person's, said before they confirm. */
const proofLine: Record<ChatPlatform, string> = {
  slack: "Next, Slack asks you to sign in. Only the account this link is for can be connected.",
  teams:
    "Next, OfRecord sends a code to this Teams account. Enter it here to show the account is yours.",
};

/** Signed in: whose account becomes whose, in which workspace, what that lets it do, and the confirm. */
export function connectConfirmPage(
  c: Context,
  input: {
    platform: ChatPlatform;
    path: string;
    name: string | null;
    workspace: string | null;
    member: string;
    confirmation: string;
  },
) {
  const title = titleOf(input.platform);
  const where = input.workspace ? html` in the ${input.workspace} workspace` : "";
  return page(
    c,
    200,
    title,
    lead(
      title,
      html`<p class="text-pretty">Connect ${account(input.platform, input.name)}${where} to OfRecord as ${input.member}?</p>
<p class="text-pretty">${input.confirmation}</p>
<p class="text-sm text-pretty text-muted-foreground">${proofLine[input.platform]} If someone sent you this link, close this page.</p>
<form method="post" action="${input.path}" class="flex flex-col"><button type="submit" class="${ui.button}">Continue</button></form>`,
    ),
  );
}

/** Teams: the code OfRecord posted to the account, given back here, connects it. */
export function connectCodePage(
  c: Context,
  input: { platform: ChatPlatform; path: string; name: string | null; pending: string },
) {
  const title = titleOf(input.platform);
  return page(
    c,
    200,
    title,
    lead(
      title,
      html`<p class="text-pretty">OfRecord sent a code to ${account(input.platform, input.name)}. Enter it to connect the account.</p>
<form method="post" action="${input.path}" class="flex flex-col gap-4">
<input type="hidden" name="pending" value="${input.pending}">
<div class="flex flex-col gap-2"><label for="code" class="${ui.label}">Code</label>
<input id="code" type="text" name="code" required inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{3} ?[0-9]{3}" maxlength="7" data-size="touch" class="${ui.input}"></div>
<p class="text-sm text-pretty text-muted-foreground">Only enter a code you see in your own ${chatPlatformNames[input.platform]}. If someone gave you a code, close this page.</p>
<button type="submit" class="${ui.button}">Connect</button>
</form>`,
    ),
  );
}

/** The account is connected. */
export const connectedPage = (c: Context, platform: ChatPlatform, name: string | null) =>
  notice(
    c,
    200,
    `${chatPlatformNames[platform]} account connected`,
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
