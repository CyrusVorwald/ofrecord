import { formatInstant, joinNames } from "@ofrecord/engine";
import type { Service } from "@ofrecord/service";
import type { Context, Env, Hono } from "hono";
import { html } from "hono/html";
import { lead, page } from "./pages.ts";
import * as ui from "./styles/classes.gen.ts";

/**
 * The public check of an Audit package (docs/security.md, Verifying a package; docs/audit-package.md,
 * Integrity), outside `/api` as the emailed pages are, since it needs no sign-in: anyone holding a
 * package asks whether OfRecord generated one with its package hash. A page with a form for a
 * person; JSON for a tool that asks for it (`Accept: application/json`). It answers only whether
 * the hash matches, the case numbers, and when each was generated.
 */
export const VERIFY_PATH = "/verify";

const TITLE = "Check an audit package";

/** The form, empty or holding the hash asked about. */
const form = (hash: string) =>
  html`<form method="get" action="${VERIFY_PATH}" class="flex flex-col gap-4">
<div class="flex flex-col gap-2"><label for="package_hash" class="${ui.label}">Package hash</label>
<input id="package_hash" name="package_hash" type="text" required spellcheck="false" autocomplete="off" value="${hash}" data-size="touch" class="${ui.input} font-mono wrap-anywhere">
<p class="text-sm text-pretty text-muted-foreground">The 64 characters on the package's cover and in manifest.json, the SHA-256 of package.json.</p></div>
<button type="submit" class="${ui.button}">Check</button>
</form>`;

/** "case 19", "cases 3 and 4". */
const casesText = (numbers: number[]) =>
  `${numbers.length === 1 ? "case" : "cases"} ${joinNames(numbers.map(String))}`;

/** When OfRecord generated it, and again if it generated the same bytes later. */
const whenText = (instants: string[]) =>
  joinNames(instants.map((at) => formatInstant(new Date(at))));

/** No hash yet: what the page is for, and the form. */
export const verifyFormPage = (c: Context) =>
  page(
    c,
    200,
    TITLE,
    lead(TITLE, [
      html`<p class="text-pretty">Enter a package's hash to see whether OfRecord generated it.</p>`,
      form(""),
    ]),
  );

/** OfRecord has no ready package with the hash: what that means, and the form to try again. */
export const notVerifiedPage = (c: Context, hash: string) =>
  page(
    c,
    404,
    "No package with this hash",
    lead("No package with this hash", [
      html`<p class="text-pretty">OfRecord did not generate an audit package whose package.json has this hash. Check that you copied all 64 characters. If you did, the package was changed after it was made, or another OfRecord made it.</p>`,
      form(hash),
    ]),
  );

/** The hash matches: which cases, when, and what that shows of the reader's copy. */
export const verifiedPage = (
  c: Context,
  hash: string,
  found: { case_numbers: number[]; generated_at: string[] },
) =>
  page(
    c,
    200,
    "OfRecord generated this package",
    lead("OfRecord generated this package", [
      html`<p class="text-pretty">OfRecord generated an audit package of ${casesText(found.case_numbers)} with this hash on ${whenText(found.generated_at)}.</p>`,
      html`<p class="text-pretty">If package.json in your copy has this SHA-256, and every file has the hash its manifest lists, your copy is the one OfRecord made, unchanged.</p>`,
      html`<p class="font-mono text-sm wrap-anywhere text-muted-foreground">${hash}</p>`,
    ]),
  );

export function bindVerify(app: Hono<Env>, deps: { service: Service }): void {
  app.get(VERIFY_PATH, async (c: Context) => {
    const hash = (c.req.query("package_hash") ?? "").trim().toLowerCase();
    const wantsJson = /\bapplication\/json\b/i.test(c.req.header("accept") ?? "");
    if (!hash) return wantsJson ? c.json({ matches: false }, 400) : verifyFormPage(c);
    const found = await deps.service.verifyAuditPackage(hash);
    if (wantsJson) return c.json(found, found.matches ? 200 : 404);
    return found.matches ? verifiedPage(c, hash, found) : notVerifiedPage(c, hash);
  });
}
