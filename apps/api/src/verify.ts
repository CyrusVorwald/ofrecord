import { formatInstant, joinNames } from "@ofrecord/engine";
import { fileSizeText, type Service } from "@ofrecord/service";
import type { Context, Env, Hono } from "hono";
import { html } from "hono/html";
import { errorResponse } from "./caller.ts";
import { fieldProblem, lead, type PageStatus, page } from "./pages.ts";
import * as ui from "./styles/classes.gen.ts";
import { boundaryOf, hashFirstPart, oneOfFew } from "./verify-upload.ts";

/**
 * The public check of an Audit package (docs/security.md, Verifying a package; docs/audit-package.md,
 * Integrity), outside `/api` as the emailed pages are, since it needs no sign-in: anyone holding a
 * package asks whether OfRecord generated one with its package hash. A page with a form for a
 * person; JSON for a tool that asks for it (`Accept: application/json`). It answers only whether
 * the hash matches, the case numbers, and when each was generated.
 */
export const VERIFY_PATH = "/verify";
/** Every key the deployment has sealed packages with, so a reader can check a package's key. */
const KEYS_PATH = "/verify/keys";

const TITLE = "Check an audit package";

/**
 * The most a chosen package.json may hold (review S4): a package of many cases with long
 * histories stays well under it. It is hashed as it arrives, a few at a time, and nothing of it
 * is kept; a larger one is checked by its hash, computed by the reader.
 */
const VERIFY_FILE_LIMIT = 16 * 1024 * 1024;

const FILE_PROBLEM = "verify-file-problem";

/**
 * The two ways to ask (wave 7, CMP-10): the hash typed or followed from the package's own link, or
 * package.json itself, whose SHA-256 the server computes on the post and then forgets, since this
 * page runs no script to compute it in the browser. Either answers the same page.
 */
const form = (hash: string, fileProblem?: string) =>
  html`<form method="get" action="${VERIFY_PATH}" class="flex flex-col gap-4">
<div class="flex flex-col gap-2"><label for="package_hash" class="${ui.label}">Package hash</label>
<input id="package_hash" name="package_hash" type="text" required spellcheck="false" autocomplete="off" value="${hash}" data-size="touch" class="${ui.input} font-mono wrap-anywhere">
<p class="text-sm text-pretty text-muted-foreground">The 64 characters on the package's cover and in manifest.json, the SHA-256 of package.json.</p></div>
<button type="submit" class="${ui.button}">Check</button>
</form>
<form method="post" action="${VERIFY_PATH}" enctype="multipart/form-data" class="flex flex-col gap-4">
<div class="flex flex-col gap-2"><label for="package_file" class="${ui.label}">Or choose package.json</label>
${fieldProblem(FILE_PROBLEM, fileProblem)}
<input id="package_file" name="package" type="file" required accept=".json,application/json" data-size="touch" aria-describedby="verify-file-help${fileProblem ? ` ${FILE_PROBLEM}` : ""}"${fileProblem ? html` aria-invalid="true"` : ""} class="${ui.input}">
<p id="verify-file-help" class="text-sm text-pretty text-muted-foreground">OfRecord computes its SHA-256 and keeps nothing of the file.</p></div>
<button type="submit" class="${ui.buttonOutline}">Check the file</button>
</form>`;

/** "case 19", "cases 3 and 4". */
const casesText = (numbers: number[]) =>
  `${numbers.length === 1 ? "case" : "cases"} ${joinNames(numbers.map(String))}`;

/** When OfRecord generated it, and again if it generated the same bytes later. */
const whenText = (instants: string[]) =>
  joinNames(instants.map((at) => formatInstant(new Date(at))));

/** No hash yet: what the page is for, and the form; or a file that could not be read, and why. */
export const verifyFormPage = (
  c: Context,
  fileProblem?: string,
  status: PageStatus = fileProblem ? 400 : 200,
) =>
  page(
    c,
    status,
    TITLE,
    lead(TITLE, [
      html`<p class="text-pretty">Enter a package's hash, or choose its package.json, to see whether OfRecord generated it.</p>`,
      form("", fileProblem),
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

/** Which keys sealed it: "signing key 3f2a…", or nothing for a package from before seals. */
const sealed = (ids: (string | null)[]) => {
  const keys = [...new Set(ids.filter((id): id is string => id !== null))];
  return keys.length === 0
    ? []
    : [
        html`<p class="text-pretty">It was sealed with ${keys.length === 1 ? "signing key" : "signing keys"} <span class="font-mono wrap-anywhere">${joinNames(keys)}</span>. Your copy's signing-key.pem must have this fingerprint, and manifest.sig must check against it. <a href="${KEYS_PATH}" class="underline underline-offset-4">Every key OfRecord has sealed with</a>.</p>`,
      ];
};

/**
 * When a trusted authority says the package existed, or that none was asked. A time is stored only
 * from a token OfRecord verified when it sealed the package (its signature, and a certificate for
 * timestamps chaining to the authority the profile pins), so the page says what was checked.
 */
const timestamped = (stamps: ({ at: string; authority: string } | null)[]) => {
  const [first] = stamps.filter((t) => t !== null);
  return first
    ? html`<p class="text-pretty">${first.authority} timestamped it: it existed by ${formatInstant(new Date(first.at))}. OfRecord checked the authority's signature and certificate before it recorded that time. Your copy's package.tsr states the same, and openssl ts -verify checks it against the authority's root.</p>`
    : html`<p class="text-pretty">It carries no trusted timestamp: this deployment names no timestamp authority, so the times above are OfRecord's own record.</p>`;
};

/** The hash matches: which cases, when, and what that shows of the reader's copy. */
export const verifiedPage = (
  c: Context,
  hash: string,
  found: {
    case_numbers: number[];
    generated_at: string[];
    signing_key_ids?: (string | null)[];
    timestamps?: ({ at: string; authority: string } | null)[];
  },
) =>
  page(
    c,
    200,
    "OfRecord generated this package",
    lead("OfRecord generated this package", [
      html`<p class="text-pretty">OfRecord generated an audit package of ${casesText(found.case_numbers)} with this hash on ${whenText(found.generated_at)}.</p>`,
      ...sealed(found.signing_key_ids ?? []),
      timestamped(found.timestamps ?? []),
      html`<p class="text-pretty">If package.json in your copy has this SHA-256, and every file has the hash its manifest lists, your copy is the one OfRecord made, unchanged.</p>`,
      html`<p class="font-mono text-sm wrap-anywhere text-muted-foreground">${hash}</p>`,
    ]),
  );

interface PublishedKey {
  id: string;
  public_key_pem: string;
  active_from: string;
  retired_at: string | null;
}

/** "In use since 3 May 2026, 14:05:07 UTC", or from and to for a retired key. */
const keyDates = (k: PublishedKey) =>
  k.retired_at
    ? `Retired. It sealed packages from ${formatInstant(new Date(k.active_from))} to ${formatInstant(new Date(k.retired_at))}, and still checks them.`
    : `In use since ${formatInstant(new Date(k.active_from))}.`;

/** Every key the deployment has sealed with, newest first: its fingerprint, when, and its public key. */
export const keysPage = (c: Context, keys: readonly PublishedKey[]) =>
  page(
    c,
    200,
    "Signing keys",
    lead("Signing keys", [
      html`<p class="text-pretty">Every key this OfRecord has sealed audit packages with, newest first. A package's signing-key.pem must have one of these fingerprints: the SHA-256 of the key in DER form.</p>`,
      ...keys.map(
        (k) =>
          html`<div class="flex flex-col gap-2"><p class="font-mono text-sm wrap-anywhere">${k.id}</p><p class="text-sm text-pretty text-muted-foreground">${keyDates(k)}</p><pre class="font-mono text-sm wrap-anywhere text-muted-foreground">${k.public_key_pem}</pre></div>`,
      ),
    ]),
  );

const chooseOne = "Choose the package's package.json.";
const tooLarge = `That file is larger than ${fileSizeText(VERIFY_FILE_LIMIT)}. Compute its SHA-256 and enter it above.`;

export function bindVerify(app: Hono<Env>, deps: { service: Service }): void {
  app.get(KEYS_PATH, async (c: Context) => {
    const keys = await deps.service.signingKeys();
    if (/\bapplication\/json\b/i.test(c.req.header("accept") ?? "")) return c.json({ keys });
    return keysPage(c, keys);
  });
  // A chosen package.json: hashed, then the check by its hash, which the address then names, so
  // the answer is the page the package's own link opens. Nothing is stored and nothing changes,
  // so a post from another site can do no harm (app.ts lets it through).
  app.post(VERIFY_PATH, async (c: Context) => {
    const boundary = boundaryOf(c.req.header("content-type"));
    const declared = Number(c.req.header("content-length") ?? 0);
    if (declared > VERIFY_FILE_LIMIT) return verifyFormPage(c, tooLarge, 413);
    if (!boundary) return verifyFormPage(c, chooseOne);
    const hashed = await oneOfFew(() => hashFirstPart(c.req.raw.body, boundary, VERIFY_FILE_LIMIT));
    if (hashed === "busy")
      return verifyFormPage(c, "Many packages are being checked now. Try again in a moment.", 503);
    if (hashed.ok) return c.redirect(`${VERIFY_PATH}?package_hash=${hashed.hash}`, 303);
    return hashed.reason === "too_large"
      ? verifyFormPage(c, tooLarge, 413)
      : verifyFormPage(c, chooseOne);
  });
  app.get(VERIFY_PATH, async (c: Context) => {
    const hash = (c.req.query("package_hash") ?? "").trim().toLowerCase();
    const wantsJson = /\bapplication\/json\b/i.test(c.req.header("accept") ?? "");
    if (!hash)
      return wantsJson
        ? errorResponse(c, {
            status: 400,
            code: "invalid",
            message: "Give the package hash: the 64 characters on its cover.",
          })
        : verifyFormPage(c);
    const found = await deps.service.verifyAuditPackage(hash);
    if (wantsJson) return c.json(found, found.matches ? 200 : 404);
    return found.matches ? verifiedPage(c, hash, found) : notVerifiedPage(c, hash);
  });
}
