import { minorUnits } from "./currency.ts";

/**
 * "30,000.00", "-1,234,567.5": a decimal numeral with its whole part grouped in threes by commas.
 * Formatted by hand, not by a locale, so every host prints the same bytes; the fraction stays as
 * written. Anything that is not a plain numeral, such as an exponent, comes back as it is. One pass
 * over the digits: the first group takes what is left over from threes, and each group after it
 * takes three, so any length prints in linear time.
 */
export function groupDigits(numeral: string): string {
  const m = /^(-?)(\d+)(\.\d+)?$/.exec(numeral);
  if (!m) return numeral;
  const whole = m[2] as string;
  const first = whole.length % 3 || 3;
  const groups = [whole.slice(0, first)];
  for (let i = first; i < whole.length; i += 3) groups.push(whole.slice(i, i + 3));
  return `${m[1]}${groups.join(",")}${m[3] ?? ""}`;
}

/** How a value is shown: its Attribute's decimal places, and an amount's currency. */
export interface NumberFormat {
  /** A whole number from 0 to 4; any other is ignored, so one bad stored setting breaks no read. */
  decimal_places?: number | undefined;
  /** An amount's currency code, shown after it; "" for an amount that names none. */
  currency?: string | undefined;
}

/** The places a setting asks for, or undefined when it asks for none or for a number outside 0 to 4. */
const placesOf = (places: number | undefined) =>
  places !== undefined && Number.isInteger(places) && places >= 0 && places <= 4
    ? places
    : undefined;

/** "1e-7" as "0.0000001", "1.5e+21" as "1500000000000000000000"; any other numeral as it is. */
function plain(numeral: string): string {
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(numeral);
  if (!m) return numeral;
  const digits = `${m[2]}${m[3] ?? ""}`;
  const point = (m[2] as string).length + Number(m[4]);
  const shifted =
    point <= 0
      ? `0.${"0".repeat(-point)}${digits}`
      : point >= digits.length
        ? digits + "0".repeat(point - digits.length)
        : `${digits.slice(0, point)}.${digits.slice(point)}`;
  const [whole = "", fraction] = shifted.split(".");
  return `${m[1]}${whole.replace(/^0+(?=\d)/, "")}${fraction ? `.${fraction}` : ""}`;
}

/** A string of digits plus one, carried: "0999" is "1000", "999" is "1000". */
function increment(digits: string): string {
  const out = digits.split("");
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i] !== "9") {
      out[i] = String(Number(out[i]) + 1);
      return out.join("");
    }
    out[i] = "0";
  }
  return `1${out.join("")}`;
}

/**
 * A plain numeral with exactly `places` places: padded with zeros, or rounded half away from zero
 * on its digits, carrying into the whole part. A result that is all zeros has no sign, since
 * "-0.00" reads as an error.
 */
function rounded(numeral: string, places: number): string {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(numeral);
  if (!m) return numeral;
  const whole = m[2] as string;
  const fraction = m[3] ?? "";
  let digits = whole + fraction.padEnd(places, "0").slice(0, places);
  if ((fraction[places] ?? "0") >= "5") digits = increment(digits);
  const cut = digits.length - places;
  const body = places ? `${digits.slice(0, cut)}.${digits.slice(cut)}` : digits;
  return /[1-9]/.test(digits) ? `${m[1]}${body}` : body;
}

/**
 * A number or an amount as a person reads it, the one text every surface shows (DECISIONS.md,
 * decimal places): grouped in threes, at the decimal places asked for, and an amount with its
 * currency's code. With no places, a number is as typed and an amount has at least its currency's
 * minor units, a longer fraction kept as stored, the same bytes as before the setting.
 *
 * Rounding works on the decimal digits, never on a double, for two reasons. Every host prints the
 * same bytes whatever its ICU data, as `groupDigits` already promised. And an amount is a decimal
 * string of up to 15 digits, which should never pass through a double. A number reads as
 * `String(v)`, the shortest numeral that reads back as the same double, so it is what was typed;
 * an exponent is spelled out only when it must be rounded or padded.
 */
export function formatNumber(value: number | string, format: NumberFormat = {}): string {
  const { currency } = format;
  const code = currency ? ` ${currency}` : "";
  const numeral = String(value);
  const places = placesOf(format.decimal_places);
  if (places !== undefined) return `${groupDigits(rounded(plain(numeral), places))}${code}`;
  // Only a plain numeral is padded; anything else, such as an exponent, comes back as it is.
  if (currency === undefined || !/^-?\d+(\.\d+)?$/.test(numeral))
    return `${groupDigits(numeral)}${code}`;
  const [whole, fraction = ""] = numeral.split(".");
  const least = minorUnits(currency);
  const padded = fraction.length < least ? `${whole}.${fraction.padEnd(least, "0")}` : numeral;
  return `${groupDigits(padded)}${code}`;
}
