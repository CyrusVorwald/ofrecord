/**
 * Whether text is an email address or a phone number (wave 7, records-lists 5.2): the one test the
 * server judges a value by before it stores it (`value-checks.ts`) and the web marks a value kept
 * from before the test by. No zod, so the web imports it.
 */

/**
 * The local part as WHATWG's valid email address reads it (html.spec.whatwg.org, "valid e-mail
 * address"), RFC 5322's atext and dots, with letters of any script, as an address in another
 * language is written (review S1).
 */
const LOCAL = /^[\p{L}\p{M}\p{N}!#$%&'*+/=?^_`{|}~.-]+$/u;
/** One label of a domain: letters of any script (an IDN) or punycode, digits, and inner hyphens. */
const LABEL = /^[\p{L}\p{N}](?:[\p{L}\p{N}\p{M}-]{0,61}[\p{L}\p{N}\p{M}])?$/u;
/** The last label: a name of letters, or punycode (`xn--p1ai`), never digits alone. */
const TOP = /^(?:[\p{L}\p{M}]{2,63}|xn--[a-z0-9-]{1,59})$/iu;

/**
 * An address as a mail program exports a contact, "Jane Doe <jane@example.org>", read down to the
 * address; anything else as it is, trimmed.
 */
export function addressOf(text: string): string {
  const said = text.normalize("NFC").trim();
  const named = /<([^<>]+)>\s*$/.exec(said);
  return (named?.[1] ?? said).trim();
}

/**
 * An address as people write one: a local part, an @, and a domain of at least two labels whose
 * last is a name or punycode, at most 320 characters; read after `addressOf`.
 */
export function isEmailAddress(text: string) {
  const address = addressOf(text);
  if (address.length > 320) return false;
  const at = address.lastIndexOf("@");
  if (at < 1) return false;
  const local = address.slice(0, at);
  const labels = address.slice(at + 1).split(".");
  return (
    LOCAL.test(local) &&
    !local.startsWith(".") &&
    !local.endsWith(".") &&
    !local.includes("..") &&
    labels.length >= 2 &&
    labels.every((l) => LABEL.test(l)) &&
    TOP.test(labels.at(-1) ?? "")
  );
}

/** An extension after the number: "x 12", "ext. 12", ", ext 12", "extension 12", "#12". */
const EXTENSION = /\s*,?\s*(?:ext(?:ension)?\.?|x|#)\s*\d{1,6}$/i;
/**
 * The number itself: digits, the marks people group them by (an en or em dash as Word and Excel
 * write a hyphen), one + first, and a vanity word in either case.
 */
const DIALLED = /^\+?[\d\s().\-\u2013\u2014/A-Za-z]+$/;

/**
 * A phone number in any country's way of writing it, a vanity number ("1-800-FLOWERS"), or an
 * internal extension alone ("x1234"): at least three digits, at most 15 with its letters before an
 * extension, and nothing but digits, grouping marks and letters, read after NFC normalization.
 * Only text that is plainly no number ("call me", "n/a") is refused (reviews S1, R2-N2).
 */
export function isPhoneNumber(text: string) {
  const said = text.normalize("NFC").trim();
  if (/^(?:ext(?:ension)?\.?|x|#)\s*\d{1,6}$/i.test(said)) return true;
  const number = said.replace(EXTENSION, "");
  const digits = number.replace(/\D/g, "").length;
  const letters = number.replace(/[^A-Za-z]/g, "").length;
  return DIALLED.test(number) && digits >= 3 && digits + letters <= 15 && letters <= 10;
}

/** What a stored phone value's text is: the text itself, or its E.164 form. */
const phoneText = (value: unknown) =>
  typeof value === "string" ? value : String((value as { e164?: unknown } | null)?.e164 ?? "");

/**
 * Why a value an Attribute holds is not what its type says, for a value kept from before the test
 * or a default set before it, or null: "Not an email address", "Not a phone number". A list is
 * flawed when any element is.
 */
export function valueFlaw(type: string, value: unknown): string | null {
  const elements = Array.isArray(value) ? value : value == null ? [] : [value];
  if (type === "email" && elements.some((v) => typeof v === "string" && !isEmailAddress(v)))
    return "Not an email address";
  if (type === "phone" && elements.some((v) => !isPhoneNumber(phoneText(v))))
    return "Not a phone number";
  return null;
}
