import { groupDigits } from "@ofrecord/schemas/number-format";
import type { QuerySubject } from "@ofrecord/schemas/query";
import { formatInstant } from "./text.ts";

export const nouns: Record<QuerySubject, [one: string, many: string]> = {
  cases: ["case", "cases"],
  requirements: ["step", "steps"],
  decisions: ["decision", "decisions"],
  records: ["record", "records"],
};

/**
 * What a case query's answer covers, as one sentence under every list and number that leaves the
 * screen (docs/api-surface.md, The case query): how many rows it counted, that they are those the
 * reader can read now, since visibility is judged now and not as of the query's time, and the
 * instant the answer is about. "Counted over 47 cases you can read now, as of 1 October
 * 2026, 17:00:00 UTC."
 */
export function coverageNote(input: {
  subject: QuerySubject;
  counted: number;
  asOf: Date | null;
  /** The reader reads only their own Cases, so two readers' numbers differ by design (design 6.2). */
  own?: boolean;
}): string {
  const [one, many] = nouns[input.subject];
  const counted = `Counted over ${groupDigits(String(input.counted))} ${input.counted === 1 ? one : many} you can read now`;
  const said = input.asOf ? `${counted}, as of ${formatInstant(input.asOf)}.` : `${counted}.`;
  return input.own ? `${said} Only your own cases are counted.` : said;
}
