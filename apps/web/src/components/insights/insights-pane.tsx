import { CHOOSE_A_STAGE, insightBuckets, measures } from "@ofrecord/schemas/insights";
import type { QueryCondition, QueryFilter } from "@ofrecord/schemas/query";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { ChevronDownIcon, XIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { ActionsMenu, type MenuAction } from "@/components/actions-menu";
import { LoadError } from "@/components/error-message";
import { ListLoading } from "@/components/page-loading";
import { SegmentedChoice } from "@/components/segmented-choice";
import { metaOptions } from "@/lib/assistant";
import { isDrill } from "@/lib/case-list";
import type { Reading } from "@/lib/display";
import { formatHours } from "@/lib/format";
import {
  type Choice,
  changeReading,
  choicesOf,
  type Insight,
  type InsightInput,
  isDateSlice,
  type MadeHere,
  type Mark,
  markDrillOf,
  measureChoices,
  shownSegment,
  shownSlice,
  useInsight,
  useStageChoices,
} from "@/lib/insights";
import type { ListField } from "@/lib/query-fields";
import { sameValue } from "@/lib/same-value";
import { BarChart } from "./bar-chart";
import { BurnUp } from "./burn-up";
import { DotChart } from "./dot-chart";
import { DrillList } from "./drill-list";
import type { RowsOf } from "./drill-rows";
import { InsightTable } from "./insight-table";
import { KeptRun, type RunActions } from "./kept-run";

/**
 * The Insights pane beside a list (docs/client/lists.md, Insights), as Linear's Insights tab
 * of the details pane: the list's own filter is its data set, so it has no filter of its own. At
 * rest: the three choices (measure, slice, segment), the display (graph, table, or number), the
 * reading, and one coverage line; the rest is in its "⋯" menu, and nothing shows only on hover.
 * Pressing a bar of cases filters the list to them at once, a chip of its own, the bar marked
 * (wave 7, RL-11; Linear's); pressing it again clears it. Any other mark (a date bucket, an empty
 * value, "Other", a segment's part), or a measure of decisions or requirements, lists its rows under
 * the reading, each drilled by the server's filter (R2-20).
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
  /** Where a mark's rows open as a list: the case list, or the decisions or the requirements list. */
  onOpenList: (subject: Insight["subject"], drill: QueryFilter) => void;
  /**
   * The read of a mark's first rows from its subject's list, for an answer cut at 2,000 rows, so
   * the pane need not know the list's filter or search.
   */
  rowsOf?: RowsOf | undefined;
  /** The bar the case list is narrowed to now, by its condition, which the pane marks. */
  drill?: QueryFilter | undefined;
  /** Narrows the case list to a bar's cases, or clears it (null). */
  onDrill: (drill: QueryCondition | null) => void;
  onClose: () => void;
  /**
   * Whether the pane fills the page, its reading above the drilled rows (Expand's key: ⌃⇧F on a
   * Mac, Linear's, and Alt Shift K elsewhere).
   */
  fullscreen?: boolean;
}

/** Whether its read is out: the first, or one again while the last answer stays shown. */
const readOut = (query: { isLoading: boolean; isPlaceholderData: boolean }) =>
  query.isLoading || query.isPlaceholderData;

export function InsightsPane(props: InsightsPaneProps) {
  const { reading, onReading } = props;
  const input = props.input(reading);
  // Time in stage reads only once a stage is chosen; until then the pane says so (CMP-9).
  const unstaged = measures[reading.measure].stages === true && !reading.stages?.length;
  const query = useInsight(input, !unstaged);
  // The stages are read only once time in stage is chosen, or the Measure select is opened, so
  // its first stage is in hand when it is chosen (review N5).
  const [wantStages, setWantStages] = useState(false);
  const stages = useStageChoices(input.project_id, unstaged || wantStages || !!reading.stages);
  const insight = unstaged ? undefined : query.data;
  const busy = readOut(query);
  // Fullscreen hides the list, so a bar lists its rows under the reading there, as Linear's does.
  const { mark, drilled, press, setMark } = useMarks(props, insight);

  const change = (part: Partial<Reading>) => {
    setMark(null);
    const first = stages[0]?.key;
    onReading(
      changeReading(
        reading,
        part.measure && measures[part.measure].stages && first
          ? { stages: [first], ...part }
          : part,
      ),
    );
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
        <Choices
          reading={reading}
          attributes={props.attributes}
          stages={stages}
          onChange={change}
          onMeasureOpen={() => setWantStages(true)}
        />
        <div aria-busy={busy || undefined} className="relative flex flex-col gap-3">
          {/* At the top of the reading, its first read too: the pane's place is held, so the bar
              never crosses the window (docs/client-architecture.md, Loading). */}
          <ListLoading active={busy} what="insight" over />
          {unstaged ? (
            <p className="text-sm">{CHOOSE_A_STAGE}</p>
          ) : insight ? (
            <ReadingView
              insight={insight}
              display={reading.display ?? "graph"}
              log={reading.log === true}
              mark={mark ?? drilled}
              onMark={press}
              onOpenCase={props.onOpenCase}
            />
          ) : query.error ? (
            <LoadError
              what="The insight"
              error={query.error}
              retry={() => query.refetch()}
              level={3}
            />
          ) : null}
        </div>
        {insight && mark && (
          <DrillList
            insight={insight}
            mark={mark}
            projectSlug={props.projectSlug}
            rowsOf={props.rowsOf}
            onOpenList={props.onOpenList}
            onClear={() => setMark(null)}
          />
        )}
        {insight && <KeptRun insight={insight} run={props.run} />}
      </div>
    </section>
  );
}

/** What this deployment makes, as the Measure select offers (review N8). */
function useMadeHere(): MadeHere {
  const features = useQuery({ ...metaOptions(), select: (m) => m.features }).data;
  return {
    drafts: features ? features.assistant || features.mcp : true,
    agents: features ? features.mcp : true,
  };
}

const same = (a: Mark | null, b: Mark) => a?.group === b.group && a.segment === b.segment;

/**
 * The mark pressed and the bar the list is narrowed to (RL-11): a press on a bar of cases with a
 * condition filters the list, or clears it when pressed again; any other lists its rows here.
 */
function useMarks(
  { drill: listed, onDrill: drillList, fullscreen }: InsightsPaneProps,
  insight: Insight | undefined,
) {
  const drill = fullscreen ? undefined : listed;
  const onDrill = fullscreen ? undefined : drillList;
  const [mark, setMark] = useState<Mark | null>(null);
  const drilled = insight && drill ? markOfDrill(insight, drill) : null;
  const press = (m: Mark) => {
    const made = onDrill && insight?.subject === "cases" ? markDrillOf(insight, m) : null;
    // Only a bar's one value narrows the list; a segment's part lists its rows here (R2-3).
    const filter = isDrill(made) ? made : null;
    if (!insight || !onDrill || !filter) {
      setMark(same(mark, m) ? null : m);
      return;
    }
    setMark(null);
    onDrill(same(drilled, m) ? null : filter);
  };
  return { mark, drilled, press, setMark };
}

/** The bar whose condition the list is narrowed to, among the reading's, or none. */
function markOfDrill(insight: Insight, drill: QueryFilter): Mark | null {
  const marks: Mark[] = insight.groups.flatMap((g) => [
    { group: g.key },
    ...g.segments.map((s) => ({ group: g.key, segment: s.key })),
  ]);
  return marks.find((m) => sameValue(markDrillOf(insight, m), drill)) ?? null;
}

/** The ways an insight shows, in the order "Show as" offers them. */
const displayChoices = [
  { value: "graph", label: "Graph" },
  { value: "table", label: "Table" },
  { value: "number", label: "Number" },
] as const;

/** Measure, slice, segment, a date slice's bucket, and the display. */
function Choices({
  reading,
  attributes,
  stages,
  onChange,
  onMeasureOpen,
}: {
  reading: Reading;
  attributes: ListField[];
  /** The stages time in stage may read. */
  stages: Choice[];
  onChange: (part: Partial<Reading>) => void;
  /** The Measure select was opened, by pointer or keys. */
  onMeasureOpen: () => void;
}) {
  const made = useMadeHere();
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
        choices={measureChoices(reading.measure, made)}
        onChange={(measure) => onChange({ measure: measure as Reading["measure"] })}
        onOpen={onMeasureOpen}
      />
      {m.stages && (
        <StagesChoice
          stages={stages}
          chosen={reading.stages ?? []}
          onChange={(chosen) => onChange({ stages: chosen })}
        />
      )}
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
      <SegmentedChoice
        legend="Show as"
        choices={displayChoices}
        value={reading.display ?? "graph"}
        onChange={(display) => onChange({ display })}
      />
    </div>
  );
}

function Select({
  label,
  value,
  choices,
  title,
  onChange,
  onOpen,
}: {
  label: string;
  value: string;
  choices: Choice[];
  title?: string;
  onChange: (value: string) => void;
  onOpen?: () => void;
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
        onPointerDown={onOpen}
        onKeyDown={onOpen}
        onChange={(event) => onChange(event.target.value)}
      >
        {grouped(choices).map(([group, list]) =>
          group ? (
            <optgroup key={group} label={group}>
              {list.map(option)}
            </optgroup>
          ) : (
            list.map(option)
          ),
        )}
      </NativeSelect>
    </div>
  );
}

const option = (c: Choice) => (
  <NativeSelectOption key={c.key} value={c.key}>
    {c.name}
  </NativeSelectOption>
);

/** Choices in runs of their group, in order; those of no group in a run of their own. */
function grouped(choices: Choice[]): [string | undefined, Choice[]][] {
  const runs: [string | undefined, Choice[]][] = [];
  for (const c of choices) {
    const last = runs.at(-1);
    if (last && last[0] === c.group) last[1].push(c);
    else runs.push([c.group, [c]]);
  }
  return runs;
}

/**
 * The stages time in stage reads, as Linear's Time in status takes its statuses: a menu of the
 * Project's stages to tick, which stays open while ticking, its button naming those chosen.
 */
function StagesChoice({
  stages,
  chosen,
  onChange,
}: {
  stages: Choice[];
  chosen: string[];
  onChange: (chosen: string[]) => void;
}) {
  const id = useId();
  const names = stages.filter((st) => chosen.includes(st.key)).map((st) => st.name);
  return (
    <div className="flex items-center gap-2 text-xs">
      <span id={id} className="w-20 shrink-0 text-muted-foreground">
        Stages
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="outline"
              size="sm"
              touch
              aria-labelledby={`${id} ${id}-chosen`}
              className="min-w-0 flex-1 justify-between font-normal"
            />
          }
        >
          <span id={`${id}-chosen`} className="truncate">
            {names.length ? names.join(", ") : "None chosen"}
          </span>
          <ChevronDownIcon aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-52">
          {stages.map((st) => (
            <DropdownMenuCheckboxItem
              key={st.key}
              checked={chosen.includes(st.key)}
              onCheckedChange={(on) =>
                onChange(on ? [...chosen, st.key] : chosen.filter((k) => k !== st.key))
              }
            >
              {st.name}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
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
