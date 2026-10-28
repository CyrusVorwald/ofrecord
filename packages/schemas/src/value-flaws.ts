/**
 * Whether text is an email address or a phone number (wave 7, records-lists 5.2): the one test the
 * server judges a value by before it stores it (`value-checks.ts`) and the web marks a value kept
 * from before the test by. No zod, so the web imports it.
 */

/**
 * An address as a person writes one: a local part, an @, and a domain with a dot and a top-level
 * name of letters, as zod's `email()` and HubSpot's importer read it; at most 320 characters.
 */
const ADDRESS =
  /^(?!\.)(?!.*\.\.)[A-Za-z0-9_'+\-.]*[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;

export const isEmailAddress = (text: string) => text.length <= 320 && ADDRESS.test(text.trim());

/** An extension after the number: "x 12", "ext. 12", "#12". */
const EXTENSION = /\s*(?:ext\.?|x|#)\s*\d{1,6}$/i;
/** The number itself: digits with the spaces, dots, dashes and brackets people group them by, one + first. */
const DIALLED = /^\+?[\d\s().-]+$/;

/**
 * A phone number as a person writes one, in any country's grouping: 7 to 15 digits (the E.164
 * maximum), only grouping marks between them, and an extension at most.
 */
export function isPhoneNumber(text: string) {
  const number = text.trim().replace(EXTENSION, "");
  const digits = number.replace(/\D/g, "").length;
  return DIALLED.test(number) && digits >= 7 && digits <= 15;
}

/** What a stored phone value's text is: the text itself, or its E.164 form. */
const phoneText = (value: unknown) =>
  typeof value === "string" ? value : String((value as { e164?: unknown } | null)?.e164 ?? "");

/**
 * Why a value an Attribute holds is not what its type says, for a value kept from before the test,
 * or null: "Not an email address", "Not a phone number". A list is flawed when any element is.
 */
export function valueFlaw(type: string, value: unknown): string | null {
  const elements = Array.isArray(value) ? value : value == null ? [] : [value];
  if (type === "email" && elements.some((v) => typeof v === "string" && !isEmailAddress(v)))
    return "Not an email address";
  if (type === "phone" && elements.some((v) => !isPhoneNumber(phoneText(v))))
    return "Not a phone number";
  return null;
}
