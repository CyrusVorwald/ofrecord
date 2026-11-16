import { measures, OTHER_GROUP } from "@ofrecord/schemas/insights";
import { builtInField, isAttributeKey, type QueryFilter } from "@ofrecord/schemas/query";
import { Button } from "@ofrecord/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ErrorMessage } from "@/components/error-message";
import { ListLoading } from "@/components/page-loading";
import { isDrill } from "@/lib/case-list";
import { counted, formatHours, grouped } from "@/lib/format";
import { type Insight, type Mark, markDrillOf, pointsOf } from "@/lib/insights";
import { DRILL_SHOWN, type DrillRow, type DrillRowsQuery, type RowsOf } from "./drill-rows";

/** A mark's own count from the answer, every row behind it, the number its bar shows. */
function markCount(insight: Insight, mark: Mark): number {
  const group = insight.groups.find((g) => g.key === mark.group);
  if (!group || mark.segment === undefined) return group?.count ?? 0;
  return group.segments.find((s) => s.key === mark.segment)?.count ?? 0;
}

/**
 * Whether a case mark's drill reads as named chips in the case list: a date bucket of a built-in
 * time, Started's included, whose range its chips name ("Started on or after 5 Oct").
 */
const namedRange = (insight: Insight, mark: Mark) =>
  mark.segment === undefined &&
  // The empty value, cases not yet ended, is no range; "Ended is empty" is no chip the list names.
  mark.group !== "" &&
  insight.bucket !== null &&
  insight.slice !== null &&
  builtInField("cases", insight.slice.key)?.kind === "instant";

/**
 * Whether a case mark is "Other" of Stage or of an Attribute, which the case list's chips name
 * ("Stage is none of Review or Decision", "Region is not empty"); "Other" of any other built-in
 * slice is not (web-16, web-19). An Attribute's date never folds into "Other", since a slice with a
 * bucket never does, nor does a yes or no; so the "none of" goes only to a field that takes it.
 */
const namedOther = (insight: Insight, mark: Mark) =>
  mark.segment === undefined &&
  mark.group === OTHER_GROUP &&
  insight.slice !== null &&
  (insight.slice.key === "stage" || isAttributeKey(insight.slice.key));

/** Whether a case mark is "No stage", the empty value of Stage, which its chip names ("Stage is empty"). */
const namedEmpty = (insight: Insight, mark: Mark) =>
  mark.segment === undefined && mark.group === "" && insight.slice?.key === "stage";

/**
 * A mark's drill, which reads its rows from its subject's list: none for a part of a measure's own
 * segment (Returned, Draft outcome), which only the reading compiles, so its rows are the answer's.
 */
const drillOf = (insight: Insight, mark: Mark) =>
  mark.segment !== undefined && measures[insight.measure].fixed ? null : markDrillOf(insight, mark);

/**
 * Whether a drill opens its subject's list: a case mark only as one value, as a bar narrows the
 * list, as a named range, as "Other" of Stage or of an Attribute, or as "No stage", never where the
 * list could not name its chips, the empty value of anything but Stage, a segment's part, a bucket
 * of an Attribute's date, "Other" of a built-in slice but Stage (R2-20 re-check); there its rows
 * list here alone.
 */
const opensTheList = (insight: Insight, mark: Mark, drill: QueryFilter) =>
  insight.subject !== "cases" ||
  isDrill(drill) ||
  namedRange(insight, mark) ||
  namedOther(insight, mark) ||
  namedEmpty(insight, mark);

/**
 * Whether the subject's list holds the measure's rows, so its first rows behind a mark are the
 * mark's: a measure of the list's own rows, never one read from the history or the Drafts, whose
 * rows no list's filter states (judgements, spans, returns; R2-20 review, M1).
 */
const readsTheList = (insight: Insight) => measures[insight.measure].reads === "rows";

/**
 * The rows behind a mark (docs/client/lists.md, Insights), as Linear lists a drilled bar's
 * issues under its chart: each row's case, its requirement, and its hours for a duration. Shown for
 * a measure of decisions or requirements, a mark that is not one value, and in fullscreen, where
 * the list is hidden; there "Show in the list" narrows the list as a bar does and leaves fullscreen
 * (review S4), for a mark the list names in chips (`opensTheList`), and for decisions and
 * requirements opens their list. Its count is the mark's own,
 * every row, as the bar shows it; its rows are the answer's, or, when the answer was cut at 2,000
 * rows, the first from the subject's list by the mark's drill for a measure of the list's own rows,
 * and otherwise the answer's, saying the rest are cut (R2-20).
 */
export function DrillList({
  insight,
  mark,
  projectSlug,
  rowsOf,
  onOpenList,
  onClear,
}: {
  insight: Insight;
  projectSlug: string;
  mark: Mark;
  /** The read of a mark's rows from its subject's list; none reads only the answer's. */
  rowsOf?: RowsOf | undefined;
  onOpenList: (subject: Insight["subject"], drill: QueryFilter) => void;
  onClear: () => void;
}) {
  const total = markCount(insight, mark);
  const drill = drillOf(insight, mark);
  const opens = drill !== null && opensTheList(insight, mark, drill);
  const points = pointsOf(insight, mark);
  const read =
    insight.points_truncated && drill && rowsOf && readsTheList(insight)
      ? rowsOf(insight.subject, drill, insight.as_of)
      : null;
  const group = insight.groups.find((g) => g.key === mark.group)?.name ?? mark.group;
  const segment = insight.segments.find((s) => s.key === mark.segment)?.name;
  const noun = { cases: "cases", requirements: "steps", decisions: "decisions" }[insight.subject];
  const more = { total, inList: opens, cut: insight.points_truncated };
  return (
    <section aria-labelledby="drill-title" className="flex flex-col gap-2 border-t pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="drill-title" className="flex-1 text-xs font-medium">
          {[group, segment].filter(Boolean).join(" · ")}: {counted(total, noun.slice(0, -1), noun)}
        </h3>
        {drill && opens && (
          <Button
            variant="outline"
            size="sm"
            touch
            onClick={() => onOpenList(insight.subject, drill)}
          >
            {
              {
                cases: "Show in the list",
                decisions: "Open in decisions",
                requirements: "Open in steps",
              }[insight.subject]
            }
          </Button>
        )}
        <Button variant="ghost" size="sm" touch onClick={onClear}>
          Clear
        </Button>
      </div>
      {read ? (
        <ListedRows
          read={read}
          points={points}
          noun={noun}
          projectSlug={projectSlug}
          more={{ ...more, cut: false }}
        />
      ) : (
        <Rows rows={points} projectSlug={projectSlug} more={more} />
      )}
    </section>
  );
}

/**
 * A mark's first rows from its subject's list, for an answer cut at 2,000 rows, each with its
 * hours where it is among the answer's rows.
 */
function ListedRows({
  read,
  points,
  noun,
  projectSlug,
  more,
}: {
  read: DrillRowsQuery;
  points: DrillRow[];
  noun: string;
  projectSlug: string;
  more: More;
}) {
  const listed = useQuery(read);
  const hours = new Map(points.map((p) => [p.id, p.value]));
  const rows = (listed.data ?? []).map((r) => ({ ...r, value: hours.get(r.id) ?? null }));
  return (
    <div aria-busy={listed.isLoading || undefined} className="relative flex flex-col">
      <ListLoading active={listed.isLoading} what={noun} over />
      {listed.error ? (
        <ErrorMessage error={listed.error}>
          <Button variant="link" className="h-auto p-0" onClick={() => listed.refetch()}>
            Try again
          </Button>
        </ErrorMessage>
      ) : (
        // Nothing drawn, and nothing counted as more, while the rows are read or after a failure.
        listed.data && <Rows rows={rows} projectSlug={projectSlug} more={more} />
      )}
    </div>
  );
}

/**
 * What the line under the rows counts from: the mark's own count, whether its list holds the rest,
 * and whether the rows are the answer's own, cut at 2,000.
 */
interface More {
  total: number;
  inList: boolean;
  cut: boolean;
}

/** The rows, each a link to its case, the first 50, then how many more the mark holds than are drawn. */
function Rows({ rows, projectSlug, more }: { rows: DrillRow[]; projectSlug: string; more: More }) {
  const drawn = rows.slice(0, DRILL_SHOWN);
  const left = more.total - drawn.length;
  return (
    <>
      <ul className="flex flex-col">
        {drawn.map((p) => (
          <li key={p.id}>
            <Link
              to="/projects/$projectSlug/cases/$caseId"
              params={{ projectSlug, caseId: p.case_id }}
              className="flex min-h-8 items-center gap-2 rounded-sm px-1 text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11"
            >
              <span className="text-muted-foreground tabular-nums">Case {p.case_number}</span>
              <span className="flex-1 truncate">{p.case_title}</span>
              {p.value !== null && <span className="tabular-nums">{formatHours(p.value)}</span>}
            </Link>
          </li>
        ))}
      </ul>
      {left > 0 && (
        <p className="text-xs text-muted-foreground">
          {grouped(left)} more
          {more.cut
            ? "; the reading lists only its first 2,000 rows."
            : more.inList
              ? "; show them in the list."
              : "."}
        </p>
      )}
    </>
  );
}
