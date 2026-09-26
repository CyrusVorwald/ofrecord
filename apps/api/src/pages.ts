import type { Context } from "hono";
import { html } from "hono/html";

/**
 * The one renderer of the server's own pages: the emailed pages and the sign-in pages that did not
 * complete. Small, no script, phone first, not indexed, never cached. Every page it renders is sent
 * with the same headers; a page may only swap its Content Security Policy, as a page with the
 * sign-out form does so the post may leave for the identity provider.
 */
export type Markup = ReturnType<typeof html>;
export type PageStatus = 200 | 202 | 400 | 403 | 404 | 409 | 410 | 413 | 422 | 500;

/** A page that posts nowhere and loads nothing but its own inline style, and is never framed. */
export const pagePolicy =
  "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'";

const styles = `
*{box-sizing:border-box}
body{font:16px/1.5 system-ui,sans-serif;margin:0 auto;max-width:32rem;padding:16px;color:#1a1a1a;background:#fff}
header p{margin:0}
h1{font-size:1.25rem;line-height:1.3;margin:.75rem 0 .25rem}
h2{font-size:1.05rem;margin:1.25rem 0 .25rem}
p{margin:.25rem 0}
a{color:#1f4fd6}
.muted{color:#555}
dl{margin:.5rem 0}
dt{font-size:.9rem;color:#555}
dd{margin:0 0 .5rem;overflow-wrap:anywhere}
ul{margin:.25rem 0;padding-left:1.25rem}
li{overflow-wrap:anywhere}
form{margin:.75rem 0;padding:.75rem;border:1px solid #ccc;border-radius:.5rem}
label{display:block;font-size:.95rem;margin-bottom:.25rem}
textarea{display:block;width:100%;min-height:3rem;font:inherit;padding:.5rem;border:1px solid #999;border-radius:.375rem}
input[type=text],select{display:block;width:100%;font:inherit;padding:.5rem;border:1px solid #999;border-radius:.375rem;margin-bottom:.5rem;background:#fff}
input[type=file]{display:block;width:100%;font:inherit;margin-bottom:.5rem}
button{display:block;width:100%;margin-top:.5rem;padding:.75rem;font:inherit;font-weight:600;border:0;border-radius:.375rem;background:#333;color:#fff}
button.primary{background:#1f4fd6}
.overdue{color:#a40000;font-weight:600}
.alert{margin:.75rem 0;padding:.75rem;border-left:4px solid #a40000;background:#fdf0f0}
.done{margin:.75rem 0;padding:.75rem;border-left:4px solid #1a7f37;background:#effaf1}
footer{margin-top:1.5rem;font-size:.9rem;color:#555}
`;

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
<meta name="robots" content="noindex"><title>${title}</title><style>${styles}</style></head>
<body>${body}</body></html>`,
    status,
  );
}

/** A page with one heading and one or more sentences. */
export function notice(
  c: Context,
  status: PageStatus,
  title: string,
  ...lines: (string | Markup)[]
) {
  return page(c, status, title, html`<h1>${title}</h1>${lines.map((l) => html`<p>${l}</p>`)}`);
}
