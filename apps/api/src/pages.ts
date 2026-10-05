import type { Context } from "hono";
import { html, raw } from "hono/html";
import { pageCss, pageStyleSource } from "./page-style.ts";

/**
 * The one renderer of the server's own pages: the emailed pages and the sign-in pages that did not
 * complete. Small, no script, phone first, not indexed, never cached. Their classes are Tailwind
 * utilities and the design system's recipes (styles/classes.gen.ts), built into one stylesheet
 * (page-style.ts). Every page it renders is sent with the same headers; a page may only swap its
 * Content Security Policy, as a page with the sign-out form does so the post may leave for the
 * identity provider.
 */
export type Markup = ReturnType<typeof html>;
export type PageStatus = 200 | 202 | 400 | 403 | 404 | 409 | 410 | 413 | 422 | 500 | 503;

/**
 * A page that posts only to the app, runs no script, loads nothing, allows only its own stylesheet
 * by its hash, and is never framed.
 */
export const pagePolicy = `default-src 'none'; style-src ${pageStyleSource}; form-action 'self'; frame-ancestors 'none'`;

/**
 * The headers every page is sent with. `same-origin` keeps a secret path out of other sites' logs
 * and still lets a browser without Fetch Metadata send the Origin a same-origin form post needs to
 * pass the csrf check.
 */
export function pageHeaders(c: Context, csp: string = pagePolicy): void {
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "same-origin");
  c.header("X-Robots-Tag", "noindex");
  c.header("Content-Security-Policy", csp);
}

/** A whole page, sent with `pageHeaders`; `csp`, when given, replaces `pagePolicy`. */
export function page(
  c: Context,
  status: PageStatus,
  title: string,
  body: Markup,
  options: { csp?: string } = {},
) {
  pageHeaders(c, options.csp);
  return c.html(
    html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${title}</title><style>${raw(pageCss)}</style></head>
<body class="antialiased"><main class="mx-auto flex max-w-xl flex-col gap-8 px-5 pt-8 pb-12">${body}</main></body></html>`,
    status,
  );
}

/** The page's one heading. */
export const heading = (title: string) =>
  html`<h1 class="text-2xl leading-tight font-semibold tracking-tight text-balance">${title}</h1>`;

/** A heading and what follows it, kept close together. */
export const lead = (title: string, rest: Markup | Markup[]) =>
  html`<div class="flex flex-col gap-4">${heading(title)}${rest}</div>`;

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
