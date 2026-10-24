import { UNSENT_TEXT_MAX } from "@ofrecord/schemas/limits";
import { uuidv7 } from "./ids";
import type { KeptFile } from "./intake-files";

// An intake form's values kept unsent on the server for their writer (wave 7, CP-5), one draft per
// process per person, saved with the tab that typed them, so a tab can tell its own words from
// another tab's and never draws one over what the reader is typing.

/** This tab, named once per page load. */
export const THIS_TAB = uuidv7();

/**
 * What is kept: the tab that typed it, the values by field slug, the files the form holds (wave 7),
 * which the server keeps 24 hours from each save that names them, and where a value was taken from
 * a file.
 */
export interface KeptIntake {
  tab: string;
  values: Record<string, unknown>;
  files: KeptFile[];
  sources: Record<string, { check_run_id: string }>;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** The kept draft in `text`; none for nothing kept or words not its own. */
export function keptIntake(text: string): KeptIntake {
  const none: KeptIntake = { tab: "", values: {}, files: [], sources: {} };
  if (!text) return none;
  try {
    const parsed: unknown = JSON.parse(text);
    if (isObject(parsed) && typeof parsed.tab === "string" && isObject(parsed.values))
      return {
        tab: parsed.tab,
        values: parsed.values,
        files: Array.isArray(parsed.files) ? (parsed.files as KeptFile[]) : [],
        sources: isObject(parsed.sources) ? (parsed.sources as KeptIntake["sources"]) : {},
      };
  } catch {
    // Not a draft of this form: nothing is drawn from it.
  }
  return none;
}

/** The text that keeps `values`, and the files and sources, as typed in `tab`; empty for nothing. */
export const keptText = (
  values: Record<string, unknown>,
  tab: string = THIS_TAB,
  extra: { files?: KeptFile[]; sources?: KeptIntake["sources"] } = {},
): string => {
  const files = extra.files ?? [];
  const sources = extra.sources ?? {};
  if (!Object.keys(values).length && !files.length) return "";
  return JSON.stringify({
    tab,
    values,
    ...(files.length ? { files } : {}),
    ...(Object.keys(sources).length ? { sources } : {}),
  });
};

/** Whether a draft is past what the server keeps, which is then said, not sent. */
export const tooLong = (text: string): boolean => text.length > UNSENT_TEXT_MAX;

/**
 * What a draft read from the server changes in this tab: the fields to draw again with its values,
 * only those the reader has not touched or holds focus in; and whether it was typed in another tab
 * while this one is being filled, in which case nothing is drawn and the form says so.
 */
export function arrival(
  kept: Pick<KeptIntake, "tab" | "values">,
  touched: ReadonlySet<string>,
  tab: string = THIS_TAB,
): { redraw: string[]; elsewhere: boolean } {
  // This tab's own draft, read after a form opened again here: drawn while nothing is touched.
  if (kept.tab === tab && touched.size > 0) return { redraw: [], elsewhere: false };
  if (kept.tab !== "" && touched.size > 0) return { redraw: [], elsewhere: true };
  return { redraw: Object.keys(kept.values).filter((s) => !touched.has(s)), elsewhere: false };
}
