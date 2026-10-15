import type { Context } from "hono";
import { html } from "hono/html";
import { header, lead, notice, page, pagePolicy, textLink } from "./pages.ts";
import * as ui from "./styles/classes.gen.ts";

/**
 * The pages of a client's sign-in (docs/security.md, OAuth): who is asking, as whom, in which
 * organization, what it may then do, and where the person goes back to, as the MCP specification
 * asks of a consent page so a client cannot borrow another's standing (the confused deputy). No
 * script; the choice is a form post to the same address.
 */

/** What the page says the client may do with each scope. */
const scopeLines = {
  read: "Read what you can read in OfRecord.",
  write:
    "Make changes as you. Anything sensitive, such as a decision on a review or an approval, waits as a draft for you to send in OfRecord.",
} as const;

/** Another of the person's Organizations: the link to this request there, and whether it was the last used. */
export interface OrganizationChoice {
  name: string;
  href: string;
  last: boolean;
}

export interface ConsentView {
  path: string;
  fields: Record<string, string>;
  client: { name: string; kind: "metadata_document" | "registered"; clientId: string };
  redirectUri: string;
  organization: string;
  member: string;
  scope: "read" | "read write";
  /** The person's other Organizations when they are in more than one. */
  organizations: OrganizationChoice[] | null;
}

/**
 * The Organization chooser, for a person in more than one: the client connects to the one the page
 * names, and each other is a link that signs them in to it first and comes back here. Links, never
 * a field of the form, so the switch is a navigation and no form post is redirected to the
 * identity provider, which the page's form-action would stop.
 */
const chooser = (view: ConsentView) =>
  view.organizations
    ? html`<div class="flex flex-col gap-1 text-sm"><p class="text-pretty text-muted-foreground">Or connect it to another organization. You sign in to it first.</p>
<ul class="flex flex-wrap gap-x-4">${view.organizations.map(
        (o) =>
          html`<li class="flex items-center gap-2"><a href="${o.href}" class="${textLink}">${o.name}</a>${o.last ? html`<span class="text-muted-foreground">Last used</span>` : ""}</li>`,
      )}</ul></div>`
    : "";

/**
 * The form may post only here, and the answer then sends the browser on to the client's own
 * address, which a browser checks against `form-action` too; so that one address is allowed.
 */
const consentPolicy = (redirectUri: string) =>
  pagePolicy.replace("form-action 'self';", `form-action 'self' ${new URL(redirectUri).origin};`);

/** Who the client says it is: a metadata document's address is its proof; a registration's name is its own word. */
const whoItIs = (client: ConsentView["client"]) =>
  client.kind === "metadata_document"
    ? html`<p class="text-sm text-pretty text-muted-foreground">Published at ${new URL(client.clientId).host}.</p>`
    : html`<p class="text-sm text-pretty text-muted-foreground">This client named itself. OfRecord has not checked the name.</p>`;

export function consentPage(c: Context, view: ConsentView) {
  const title = `Connect ${view.client.name} to OfRecord`;
  const hidden = Object.entries(view.fields).map(
    ([name, value]) => html`<input type="hidden" name="${name}" value="${value}">`,
  );
  const scopes = view.scope === "read" ? [scopeLines.read] : [scopeLines.read, scopeLines.write];
  return page(
    c,
    200,
    title,
    html`${header(view.organization, view.member)}
${lead(
  title,
  html`<p class="text-pretty">${view.client.name} will act as you in ${view.organization}.</p>
${chooser(view)}
${whoItIs(view.client)}
<p class="text-pretty">It can:</p>
<ul class="list-disc space-y-1 pl-5">${scopes.map((line) => html`<li class="text-pretty">${line}</li>`)}</ul>
<p class="text-pretty">After you choose, you go back to ${new URL(view.redirectUri).host}.</p>
<p class="text-sm text-pretty text-muted-foreground">Only connect a client you started connecting yourself. An administrator can revoke it for everyone at any time.</p>
<form method="post" action="${view.path}" class="flex flex-col gap-4">
${hidden}
<button type="submit" name="decision" value="allow" class="${ui.button}">Connect</button>
<button type="submit" name="decision" value="deny" class="${ui.buttonOutline}">Cancel</button>
</form>`,
)}`,
    { csp: consentPolicy(view.redirectUri) },
  );
}

/**
 * The client is not on the organization's list: what the person can do, with the client id an
 * administrator allows it by, and the way back to the client when that is the person's own
 * computer; a client no one vouched for may name any other site, which the page does not link to
 * (RFC 9700, section 4.11.2).
 */
export function notAllowedPage(
  c: Context,
  view: { name: string; clientId: string; organization: string; back: string | null },
) {
  return page(
    c,
    403,
    `${view.name} is not allowed`,
    html`${header(view.organization)}
${lead(
  `${view.name} is not allowed`,
  html`<p class="text-pretty">${view.organization} has not allowed ${view.name} to connect to OfRecord. Ask an administrator to allow it. They need this client id:</p>
<p class="text-sm wrap-anywhere">${view.clientId}</p>
${view.back ? html`<a href="${view.back}" class="${ui.buttonOutline}">Go back to ${view.name}</a>` : html`<p class="text-pretty">Close this page to go back.</p>`}`,
)}`,
  );
}

/**
 * The consent form was posted after the person's session ended: the way to sign in and come back,
 * as a link, since a form post may not be redirected on to the identity provider.
 */
export const sessionEndedPage = (c: Context, signIn: string) =>
  page(
    c,
    401,
    "Sign in to connect",
    lead(
      "Sign in to connect",
      html`<p class="text-pretty">You were signed out before you chose. Sign in, then choose again.</p>
<a href="${signIn}" class="${ui.button}">Sign in</a>`,
    ),
  );

/** A sign-in request that cannot go back to the client safely: said here, never sent on. */
export const badRequestPage = (c: Context, why: string) =>
  notice(c, 400, "This sign-in link does not work", why, "Start connecting again from the client.");
