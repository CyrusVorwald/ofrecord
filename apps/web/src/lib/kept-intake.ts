import { UNSENT_TEXT_MAX } from "@ofrecord/schemas/limits";
import { uuidv7 } from "./ids";

// An intake form's values kept unsent on the server for their writer (wave 7, CP-5), one draft per
// process per person, saved with the tab that typed them, so a tab can tell its own words from
// another tab's and never draws one over what the reader is typing.

/** This tab, named once per page load. */
export const THIS_TAB = uuidv7();

/** What is kept: the tab that typed it and the values by field slug. */
export interface KeptIntake {
  tab: string;
  values: Record<string, unknown>;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** The kept draft in `text`; none for nothing kept or words not its own. */
export function keptIntake(text: string): KeptIntake {
  if (!text) return { tab: "", values: {} };
  try {
    const parsed: unknown = JSON.parse(text);
    if (isObject(parsed) && typeof parsed.tab === "string" && isObject(parsed.values))
      return { tab: parsed.tab, values: parsed.values };
  } catch {
    // Not a draft of this form: nothing is drawn from it.
  }
  return { tab: "", values: {} };
}

/** The text that keeps `values` as typed in `tab`; empty when nothing is typed. */
export const keptText = (values: Record<string, unknown>, tab: string = THIS_TAB): string =>
  Object.keys(values).length ? JSON.stringify({ tab, values }) : "";

/** Whether a draft is past what the server keeps, which is then said, not sent. */
export const tooLong = (text: string): boolean => text.length > UNSENT_TEXT_MAX;

/**
 * What a draft read from the server changes in this tab: the fields to draw again with its values,
 * only those the reader has not touched or holds focus in; and whether it was typed in another tab
 * while this one is being filled, in which case nothing is drawn and the form says so.
 */
export function arrival(
  kept: KeptIntake,
  touched: ReadonlySet<string>,
  tab: string = THIS_TAB,
): { redraw: string[]; elsewhere: boolean } {
  if (kept.tab === tab) return { redraw: [], elsewhere: false };
  if (kept.tab !== "" && touched.size > 0) return { redraw: [], elsewhere: true };
  return { redraw: Object.keys(kept.values).filter((s) => !touched.has(s)), elsewhere: false };
}
