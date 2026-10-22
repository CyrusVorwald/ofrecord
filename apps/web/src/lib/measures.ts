import type { InsightMeasure } from "@ofrecord/schemas/insights";
import type { Output } from "@/lib/api";
import { formatHours, formatShare } from "@/lib/format";

/**
 * The rows of "How decisions are going" (docs/client-architecture.md, Accuracy and health): each
 * measure over the last four weeks and the four before, and the change, as text with no colour.
 */
export type Window = Output<"get-process-health">["changed"]["after"];

export interface MeasureRow {
  label: string;
  after: string;
  before: string;
  /** Empty when either window has nothing to compare. */
  change: string;
  /** The Insight that charts it, one click from its number, as Linear's are; null for none. */
  insight: InsightMeasure | null;
}

const NO_DECISIONS = "No decisions in this window";
const NO_CASES = "No cases in this window";
const NO_DRAFTS = "No drafts in this window";

/** A signed difference in the text's own minus sign: "+3", "−0.4 h", "0". */
const signed = (n: number, unit = "") => {
  const rounded = Math.round(n * 10) / 10;
  const sign = rounded > 0 ? "+" : rounded < 0 ? "−" : "";
  return `${sign}${Math.abs(rounded)}${unit}`;
};

const count = (label: string, of: (w: Window) => number) => (after: Window, before: Window) => ({
  label,
  after: String(of(after)),
  before: String(of(before)),
  change: signed(of(after) - of(before)),
});

const hours =
  (label: string, of: (w: Window) => number | null, empty: string) =>
  (after: Window, before: Window) => {
    const [a, b] = [of(after), of(before)];
    return {
      label,
      after: a === null ? empty : formatHours(a),
      before: b === null ? empty : formatHours(b),
      change: a === null || b === null ? "" : signed(a - b, " h"),
    };
  };

/** A share with the count behind it: "10% · 2 of 20 cases". */
const share =
  (
    label: string,
    of: (w: Window) => { part: number; whole: number; share: number | null },
    noun: string,
    empty: string,
  ) =>
  (after: Window, before: Window) => {
    const text = (w: Window) => {
      const s = of(w);
      return s.share === null ? empty : `${formatShare(s.share)} · ${s.part} of ${s.whole} ${noun}`;
    };
    const [a, b] = [of(after).share, of(before).share];
    return {
      label,
      after: text(after),
      before: text(before),
      // From the whole percents shown, so the change is the difference a reader sees.
      change:
        a === null || b === null
          ? ""
          : `${signed(Math.round(a * 100) - Math.round(b * 100))} points`,
    };
  };

type Row = (after: Window, before: Window) => Omit<MeasureRow, "insight">;

const rows: [Row, InsightMeasure | null][] = [
  [count("Review and approval decisions", (w) => w.judgements), "decisions"],
  [
    hours("Hours to decide, median", (w) => w.hours_to_decide.median, NO_DECISIONS),
    "time_to_decide",
  ],
  [hours("Hours to decide, 90th", (w) => w.hours_to_decide.p90, NO_DECISIONS), "time_to_decide"],
  [
    share(
      "Cases returned",
      (w) => ({ part: w.cases_returned, whole: w.cases_judged, share: w.returned_share }),
      "cases",
      NO_CASES,
    ),
    "returns",
  ],
  [
    share(
      "Evidence opened before deciding",
      (w) => ({
        part: w.opened_evidence,
        whole: w.naming_evidence,
        share: w.opened_evidence_share,
      }),
      "decisions",
      NO_DECISIONS,
    ),
    "evidence_opened",
  ],
  [count("Decisions citing a page", (w) => w.citing_page), null],
  [count("Drafts sent as is", (w) => w.drafts.sent_as_is), "draft_outcomes"],
  [count("Drafts edited", (w) => w.drafts.edited), "draft_outcomes"],
  [count("Drafts discarded", (w) => w.drafts.discarded), "draft_outcomes"],
  [
    hours(
      "Hours from drafted to resolved, median",
      (w) => w.drafts.hours_to_resolve.median,
      NO_DRAFTS,
    ),
    null,
  ],
];

export const measureRows = (after: Window, before: Window): MeasureRow[] =>
  rows.map(([row, insight]) => ({ ...row(after, before), insight }));

/**
 * Whether a window counted nothing to compare with: no decision, no case judged, no page cited, and
 * no draft, so the table says it once instead of on each row (AU-6).
 */
export const quietWindow = (w: Window): boolean =>
  w.judgements === 0 &&
  w.cases_judged === 0 &&
  w.citing_page === 0 &&
  w.drafts.sent_as_is + w.drafts.edited + w.drafts.discarded === 0;
