import type { Context } from "hono";
import { html, raw } from "hono/html";
import { pageCss, pageStyleSource } from "./page-style.ts";
import { signOutFormAction } from "./sign-out.ts";

/**
 * The one renderer of the server's own pages: the emailed pages and the sign-in pages that did not
 * complete. Small, no script, phone first, not indexed, never cached. Their classes are Tailwind
 * utilities and the design system's recipes (styles/classes.gen.ts), built into one stylesheet
 * (page-style.ts). Every response under `/auth` and `/email`, a redirect as much as a page, is sent
 * with `pageHeaders` (app.ts); a page may only swap its Content Security Policy, as a page with the
 * sign-out form does so the post may leave for the identity provider.
 */
export type Markup = ReturnType<typeof html>;
const pageStatuses = [200, 202, 400, 401, 403, 404, 409, 410, 413, 422, 429, 500, 503] as const;
export type PageStatus = (typeof pageStatuses)[number];

/** Whether a page may answer with `status`. */
export const isPageStatus = (status: number): status is PageStatus =>
  (pageStatuses as readonly number[]).includes(status);

/**
 * A page runs no script, loads nothing, allows only its own stylesheet by its hash, takes no base
 * address, and is never framed; it posts only to the app unless it signs out (`signOutPolicy`).
 */
export const policy = (formAction: string) =>
  `default-src 'none'; style-src ${pageStyleSource};${formAction} frame-ancestors 'none'; base-uri 'none'`;
export const pagePolicy = policy(" form-action 'self';");
/**
 * A page with the sign-out form: sign-out ends at the identity provider, so form posts may leave
 * for its origin (sign-out.ts), or for anywhere while that origin cannot be read.
 */
export const signOutPolicy = (target: string | null | undefined) => {
  const formAction = signOutFormAction(target);
  return policy(formAction ? ` ${formAction};` : "");
};

declare module "hono" {
  interface ContextVariableMap {
    /** Where a sign-out form's post may end (sign-out.ts), read for the pages under `/auth` and `/email`. */
    signOutTarget: string | null | undefined;
  }
}

/** The browser features every response grants: none of the device, payment, or tracking ones. */
export const PERMISSIONS_POLICY = [
  "accelerometer",
  "browsing-topics",
  "camera",
  "display-capture",
  "geolocation",
  "gyroscope",
  "hid",
  "magnetometer",
  "microphone",
  "midi",
  "payment",
  "serial",
  "usb",
]
  .map((feature) => `${feature}=()`)
  .join(", ");

/** What the server's own pages and redirects add to every response's headers: never stored or indexed. */
export async function pageHeaders(c: Context, next: () => Promise<void>): Promise<void> {
  c.header("Cache-Control", "no-store");
  c.header("X-Robots-Tag", "noindex");
  c.header("Content-Security-Policy", pagePolicy);
  await next();
}

/** A whole page; `csp`, when given, replaces `pagePolicy`. */
export function page(
  c: Context,
  status: PageStatus,
  title: string,
  body: Markup,
  options: { csp?: string } = {},
) {
  if (options.csp) c.header("Content-Security-Policy", options.csp);
  return c.html(
    // The emailed page's decision bar is held at the foot of the screen: whatever takes focus or is
    // scrolled to stops above it, never under it (WCAG 2.4.11, focus not obscured).
    html`<!doctype html>
<html lang="en" class="scroll-pb-36"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${title}</title><style>${raw(pageCss)}</style></head>
<body class="antialiased"><main class="mx-auto flex max-w-xl flex-col gap-8 px-5 pt-8 pb-12">${body}</main></body></html>`,
    status,
  );
}

/**
 * Whose page this is: the Organization, and the person the link was sent to when that is shown; on
 * a participant's page, with the way out beside their name, at the top where it is read first.
 */
export const header = (organization: string, recipient?: string, notYou = false) =>
  html`<header class="flex flex-col gap-0.5 text-sm"><p class="font-medium">${organization}</p>${recipient ? html`<p class="text-muted-foreground">For ${recipient}${notYou ? " · Not you? Close this page." : ""}</p>` : ""}</header>`;

/** A link in a page's text, as tall as a touch target. */
export const textLink =
  "flex min-h-11 w-fit items-center rounded-xs underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** The page's one heading. */
export const heading = (title: string) =>
  html`<h1 class="text-2xl leading-tight font-semibold tracking-tight text-balance">${title}</h1>`;

/** A heading and what follows it, kept close together. */
export const lead = (title: string, rest: Markup | Markup[]) =>
  html`<div class="flex flex-col gap-4">${heading(title)}${rest}</div>`;

/** Why a field was refused, between its label and the field, which names it in `aria-describedby`. */
export const fieldProblem = (id: string, problem: string | undefined) =>
  problem ? html`<p id="${id}" class="text-sm font-medium text-destructive">${problem}</p>` : "";

/** One problem a page's summary lists: the control it links to, when a field shows it, and its words. */
export interface PageProblem {
  field?: string;
  text: string;
}

/** A refused page's title, which a screen reader reads first: "Error: " before it (GOV.UK). */
export const titleOf = (title: string, problems: readonly PageProblem[]) =>
  problems.length ? `Error: ${title}` : title;

/** A field's attributes that point at its problem, when it has one. */
export const describedBy = (id: string, problem: string | undefined, help = "") =>
  problem
    ? html` aria-describedby="${`${help} ${id}`.trim()}" aria-invalid="true"`
    : help
      ? html` aria-describedby="${help}"`
      : "";

/** A page with one heading and one or more sentences. */
export function notice(
  c: Context,
  status: PageStatus,
  title: string,
  ...lines: (string | Markup)[]
) {
  return page(
    c,
    status,
    title,
    lead(
      title,
      lines.map((l) => html`<p class="text-pretty">${l}</p>`),
    ),
  );
}
