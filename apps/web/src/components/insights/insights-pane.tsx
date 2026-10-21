import { insightBuckets, measures } from "@ofrecord/schemas/insights";
import type { QueryFilter } from "@ofrecord/schemas/query";
import { Button } from "@ofrecord/ui/components/button";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { Toggle } from "@ofrecord/ui/components/toggle";
import { cn } from "@ofrecord/ui/lib/utils";
import { XIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { ActionsMenu, type MenuAction } from "@/components/actions-menu";
import { LoadError } from "@/components/error-message";
import { PageLoading } from "@/components/page-loading";
import type { Reading } from "@/lib/display";
import { formatHours } from "@/lib/format";
import {
  type Choice,
  changeReading,
  choicesOf,
  type Insight,
  type InsightInput,
  isDateSlice,
  type Mark,
  shownSegment,
  shownSlice,
  useInsight,
} from "@/lib/insights";
import type { ListField } from "@/lib/query-fields";
import { BarChart } from "./bar-chart";
import { BurnUp } from "./burn-up";
import { DotChart } from "./dot-chart";
import { DrillList } from "./drill-list";
import { InsightTable } from "./insight-table";
import { KeptRun, type RunActions } from "./kept-run";

/**
 * The Insights pane beside a list (docs/client-architecture.md, Insights), as Linear's Insights tab
 * of the details pane: the list's own filter is its data set, so it has no filter of its own. At
 * rest: the three choices (measure, slice, segment), the display (graph, table, or number), the
 * reading, and one coverage line; the rest is in its "⋯" menu, and nothing shows only on hover.
 * Pressing a mark lists the rows behind it under the reading.
 */
export interface InsightsPaneProps {
  projectSlug: string;
  input: (reading: Reading) => InsightInput;
  reading: Reading;
  onReading: (reading: Reading) => void;
  /** The Attributes a measure of cases may slice by. */
  attributes: ListField[];
  menu: MenuAction[];
  run: RunActions;
  onOpenCase: (caseId: string) => void;
  /** Where a mark's rows open as a list: the case list filtered, or the decisions list. */
  onOpenList: (subject: Insight["subject"], drill: QueryFilter) => void;
  onClose: () => void;
  /** Whether the pane fills the page, its reading above the drilled rows (⌃⇧F, Linear's key). */
  fullscreen?: boolean;
}

export function InsightsPane(props: InsightsPaneProps) {
  const { reading, onReading } = props;
  const query = useInsight(props.input(reading));
  const [mark, setMark] = useState<Mark | null>(null);
  const insight = query.data;
  const change = (part: Partial<Reading>) => {
    setMark(null);
    onReading(changeReading(reading, part));
  };
  return (
    <section aria-labelledby="insights-title" className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center gap-1 border-b px-4 py-2">
        <h2 id="insights-title" className="flex-1 text-sm font-medium">
          Insights
        </h2>
        <ActionsMenu label="Insights options" actions={props.menu} />
        <Button
          variant="ghost"
          size="icon-sm"
          touch
          aria-label="Close insights"
          onClick={props.onClose}
        >
          <XIcon aria-hidden />
        </Button>
      </header>
      <div
        className={cn(
          "flex flex-col gap-4 overflow-y-auto px-4 py-3",
          props.fullscreen && "mx-auto w-full max-w-4xl px-8 py-6",
        )}
      >
        <Choices reading={reading} attributes={props.attributes} onChange={change} />
        <div
          aria-busy={query.isPlaceholderData || undefined}
          className="flex flex-col gap-3 transition-opacity aria-busy:opacity-60"
        >
          {insight ? (
            <ReadingView
              insight={insight}
              display={reading.display ?? "graph"}
              log={reading.log === true}
              mark={mark}
              onMark={(m) => setMark(same(mark, m) ? null : m)}
              onOpenCase={props.onOpenCase}
            />
          ) : query.error ? (
            <LoadError what="The insight" error={query.error} retry={() => query.refetch()} />
          ) : (
            <PageLoading />
          )}
        </div>
        {insight && mark && (
          <DrillList
            insight={insight}
            mark={mark}
            projectSlug={props.projectSlug}
            onOpenList={props.onOpenList}
            onClear={() => setMark(null)}
          />
        )}
        {insight && <KeptRun insight={insight} run={props.run} />}
      </div>
    </section>
  );
}

const same = (a: Mark | null, b: Mark) => a?.group === b.group && a.segment === b.segment;

/** Measure, slice, segment, a date slice's bucket, and the display. */
function Choices({
  reading,
  attributes,
  onChange,
}: {
  reading: Reading;
  attributes: ListField[];
  onChange: (part: Partial<Reading>) => void;
}) {
  const m = measures[reading.measure];
  const slices = choicesOf(reading, "slice", attributes);
  const segments = choicesOf(reading, "segment", attributes);
  const slice = shownSlice(reading);
  const dated = isDateSlice(reading, attributes);
  return (
    <div className="flex flex-col gap-2">
      <Select
        label="Measure"
        value={reading.measure}
        title={m.description}
        choices={Object.entries(measures).map(([key, d]) => ({ key, name: d.name }))}
        onChange={(measure) => onChange({ measure: measure as Reading["measure"] })}
      />
      {slices.length > 0 && (
        <Select
          label="Slice"
          value={slice}
          choices={slices}
          onChange={(s) => onChange({ slice: s })}
        />
      )}
      {dated && (
        <Select
          label="By"
          value={reading.bucket ?? "month"}
          choices={insightBuckets.map((b) => ({ key: b, name: b[0]?.toUpperCase() + b.slice(1) }))}
          onChange={(b) => onChange({ bucket: b as Reading["bucket"] })}
        />
      )}
      {segments.length > 0 && (
        <Select
          label="Segment"
          value={shownSegment(reading)}
          choices={segments}
          onChange={(s) => onChange({ segment: s })}
        />
      )}
      <fieldset className="flex items-center gap-2">
        <legend className="sr-only">Show as</legend>
        {(["graph", "table", "number"] as const).map((d) => (
          <Toggle
            key={d}
            size="sm"
            pressed={(reading.display ?? "graph") === d}
            onPressedChange={() => onChange({ display: d })}
            className="max-md:min-h-11"
          >
            {d[0]?.toUpperCase() + d.slice(1)}
          </Toggle>
        ))}
      </fieldset>
    </div>
  );
}

function Select({
  label,
  value,
  choices,
  title,
  onChange,
}: {
  label: string;
  value: string;
  choices: Choice[];
  title?: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center gap-2 text-xs">
      <label htmlFor={id} className="w-20 shrink-0 text-muted-foreground">
        {label}
      </label>
      <NativeSelect
        id={id}
        size="sm"
        className="flex-1"
        title={title}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {choices.map((c) => (
          <NativeSelectOption key={c.key} value={c.key}>
            {c.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );
}

/** The answer as a graph with its table under it, the table alone, or one number. */
function ReadingView({
  insight,
  display,
  log,
  mark,
  onMark,
  onOpenCase,
}: {
  insight: Insight;
  display: NonNullable<Reading["display"]>;
  log: boolean;
  mark: Mark | null;
  onMark: (mark: Mark) => void;
  onOpenCase: (caseId: string) => void;
}) {
  const table = <InsightTable insight={insight} selected={mark} onMark={onMark} />;
  const lines: ReactNode[] = [];
  if (insight.note)
    lines.push(
      <p key="note" className="text-sm">
        {insight.note}
      </p>,
    );
  lines.push(
    <p key="coverage" className="text-xs text-muted-foreground">
      {insight.coverage.note}
    </p>,
  );
  if (display === "number")
    return (
      <>
        <p className="flex flex-col">
          <span className="text-3xl font-medium tabular-nums">
            {insight.chart === "dots" ? formatHours(insight.number) : insight.number}
          </span>
          <span className="text-xs text-muted-foreground">
            {insight.chart === "dots" ? "Median" : measures[insight.measure].name}
          </span>
        </p>
        {lines}
      </>
    );
  if (display === "table" || insight.total === 0)
    return (
      <>
        {insight.total > 0 && table}
        {lines}
      </>
    );
  const graph =
    insight.chart === "dots" ? (
      <DotChart insight={insight} selected={mark} onMark={onMark} onOpen={onOpenCase} log={log} />
    ) : insight.chart === "burn_up" ? (
      <BurnUp insight={insight} />
    ) : (
      <BarChart insight={insight} selected={mark} onMark={onMark} />
    );
  return (
    <>
      {graph}
      {table}
      {lines}
    </>
  );
}
