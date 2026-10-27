// A time of day as a reader reads it, one wording for the server's sentences and emails and the
// web app's every time (wave 7, daily review R2-N3).

/** A reader's time format: "14:05", or "2:05 pm" on a 12-hour clock. */
export type TimeFormat = "24h" | "12h";

const two = (n: number): string => String(n).padStart(2, "0");

/** `h`:`m` in `format`: "14:05", or "2:05 pm", "12:30 am". */
export function clockText(h: number, m: number, format: TimeFormat = "24h"): string {
  if (format === "24h") return `${two(h)}:${two(m)}`;
  return `${h % 12 || 12}:${two(m)} ${h < 12 ? "am" : "pm"}`;
}
