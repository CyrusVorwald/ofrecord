import { allOf, isAnd, type QueryFilter } from "@ofrecord/schemas/query";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, type Mock, screen, spyOn, waitFor, within } from "storybook/test";
import { FilterBar } from "@/components/cases/filter-bar";
import { ConfirmDefault } from "@/components/views/confirm-default";
import { type CasesSearch, listDefaults, treeOf } from "@/lib/case-list";
import type { Reading } from "@/lib/display";
import type { Insight } from "@/lib/insights";
import { keys } from "@/lib/keys";
import { fieldOf, type ListField } from "@/lib/query-fields";
import { processList } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import { settled as stable } from "@/testing/stability";
import {
  caseListExtras,
  caseRow,
  held,
  listQueries,
  mockApi,
  never,
  PROJECT_ID,
  page,
  people,
  processListItem,
  purchaseDefinition,
  purchaseProcessQuery,
  purchasing,
  type Route,
  release,
  session,
  setDefaultRefused,
  settled,
  VIEW_CHANGED,
  viewRow,
  wide,
  withToaster,
} from "@/testing/stories";
import { BarChart } from "./bar-chart";
import { BurnUp } from "./burn-up";
import { DotChart } from "./dot-chart";
import { DrillList } from "./drill-list";
import { InsightTable } from "./insight-table";
import { InsightsPane } from "./insights-pane";
import { KeptRun } from "./kept-run";
import { InsightsBeside } from "./list-insights";

const base: Pick<
  Insight,
  | "bucket"
  | "segments"
  | "lines"
  | "series"
  | "points_truncated"
  | "note"
  | "as_of"
  | "computed_at"
  | "query_hash"
  | "result_hash"
  | "query_run_id"
  | "coverage"
> = {
  bucket: null,
  segments: [],
  lines: [],
  series: [],
  points_truncated: false,
  note: null,
  as_of: "2026-10-15T14:02:00Z",
  computed_at: "2026-10-15T14:02:00Z",
  query_hash: "q",
  result_hash: "r",
  query_run_id: null,
  coverage: {
    counted: 39,
    as_of: null,
    time_zone: "UTC",
    note: "Counted over 39 decisions you can read now.",
  },
};

/** An answer before each mark's drill: what the stories write, the drills added as the server adds them. */
type Undrilled = Omit<Insight, "groups"> & {
  groups: (Omit<Insight["groups"][number], "drill" | "segments"> & {
    segments: Omit<Insight["groups"][number]["segments"][number], "drill">[];
  })[];
};

/** Each mark's drill, each value `is any of` its key, enough for these fixtures. */
const drilled = (insight: Undrilled): Insight => {
  const of = (field: { key: string } | null, key: string) =>
    field ? [{ field: field.key, op: "any_of" as const, value: [key] }] : [];
  return {
    ...insight,
    groups: insight.groups.map((g) => ({
      ...g,
      drill: allOf(...of(insight.slice, g.key)),
      segments: g.segments.map((s) => ({
        ...s,
        drill: allOf(...of(insight.slice, g.key), ...of(insight.segment, s.key)),
      })),
    })),
  };
};

const point = (id: number, group: string, value: number | null, segment: string | null = null) => ({
  id: `p${id}`,
  case_id: `c${id}`,
  case_number: id,
  case_title: `Vendor ${id}`,
  requirement: group,
  groups: [group],
  segment,
  value,
  at: "2026-10-10T00:00:00Z",
});

/** Time to decide by requirement: a dot per decision, the median and the 90th. */
const durations: Insight = drilled({
  ...base,
  measure: "time_to_decide",
  subject: "decisions",
  chart: "dots",
  slice: { key: "requirement", name: "Requirement" },
  segment: null,
  percentiles: [50, 90],
  groups: [
    {
      key: "budget",
      name: "Budget review",
      count: 4,
      segments: [],
      percentiles: [
        { p: 50, value: 3 },
        { p: 90, value: 11 },
      ],
      under: [
        { p: 50, count: 2 },
        { p: 90, count: 4 },
      ],
      over: 0,
    },
    {
      key: "legal",
      name: "Legal review",
      count: 2,
      segments: [],
      percentiles: [
        { p: 50, value: 9 },
        { p: 90, value: 14 },
      ],
      under: [
        { p: 50, count: 1 },
        { p: 90, count: 2 },
      ],
      over: 0,
    },
  ],
  lines: [
    { p: 50, value: 5 },
    { p: 90, value: 14 },
  ],
  points: [
    point(1, "budget", 2),
    point(2, "budget", 3),
    point(3, "budget", 5),
    point(4, "budget", 11),
    point(5, "legal", 9),
    point(6, "legal", 14),
  ],
  total: 6,
  number: 5,
});

/** Requirements by timeliness: bars split in its fixed colours. */
const counts: Insight = drilled({
  ...base,
  measure: "requirements",
  subject: "requirements",
  chart: "bars",
  slice: { key: "requirement", name: "Requirement" },
  segment: { key: "timeliness", name: "Timeliness" },
  percentiles: [],
  segments: [
    { key: "on_time", name: "Decided on time" },
    { key: "late", name: "Decided late" },
    { key: "overdue", name: "Overdue" },
  ],
  groups: [
    {
      key: "budget",
      name: "Budget review",
      count: 5,
      segments: [
        { key: "on_time", name: "Decided on time", count: 3 },
        { key: "late", name: "Decided late", count: 1 },
        { key: "overdue", name: "Overdue", count: 1 },
      ],
      percentiles: [],
      under: [],
      over: 0,
    },
    {
      key: "legal",
      name: "Legal review",
      count: 2,
      segments: [{ key: "on_time", name: "Decided on time", count: 2 }],
      percentiles: [],
      under: [],
      over: 0,
    },
  ],
  points: [
    point(1, "budget", null, "on_time"),
    point(2, "budget", null, "on_time"),
    point(3, "budget", null, "on_time"),
    point(4, "budget", null, "late"),
    point(5, "budget", null, "overdue"),
    point(6, "legal", null, "on_time"),
    point(7, "legal", null, "on_time"),
  ],
  total: 7,
  number: 7,
  coverage: { ...base.coverage, note: "Counted over 7 requirements you can read now." },
});

const history: Insight = {
  ...counts,
  measure: "opened_and_closed",
  chart: "burn_up",
  slice: null,
  segment: null,
  segments: [],
  groups: [],
  points: [],
  bucket: "week",
  series: [
    { key: "2026-09-28", name: "Week of 28 Sept", opened: 4, closed: 1 },
    { key: "2026-10-05", name: "Week of 5 Oct", opened: 9, closed: 5 },
    { key: "2026-10-12", name: "Week of 12 Oct", opened: 12, closed: 9 },
  ],
};

interface Args {
  onMark: Mock;
  onOpen: Mock;
  onOpenList: Mock;
  onClear: Mock;
  onReplay: Mock;
  onReading: Mock;
  onClose: Mock;
  onDrill: Mock;
}

const meta: Meta<Args> = {
  title: "Insights",
  args: {
    onMark: fn(),
    onOpen: fn(),
    onOpenList: fn(),
    onClear: fn(),
    onReplay: fn(),
    onReading: fn(),
    onClose: fn(),
    onDrill: fn(),
  },
  decorators: [
    // The pane at its own width; a story of the whole list beside it (`page`) takes the window's.
    (Story, { parameters }) =>
      parameters.page ? (
        <Story />
      ) : (
        <div className="flex w-105 flex-col gap-4 border p-4">
          <Story />
        </div>
      ),
  ],
};
export default meta;
type Story = StoryObj<Args>;

/** A dot per decision, each lane's name a button that drills into its rows. */
export const Durations: Story = {
  render: (args) => (
    <DotChart insight={durations} selected={null} onMark={args.onMark} onOpen={args.onOpen} />
  ),
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByText("Median")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: /Budget review/ }));
    await expect(args.onMark).toHaveBeenCalledWith({ group: "budget" });
  },
};

/** The same durations on a log scale, a tenth of an hour to a hundred. */
export const DurationsLog: Story = {
  render: (args) => (
    <DotChart insight={durations} selected={null} onMark={args.onMark} onOpen={args.onOpen} log />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText("0.1 h")).toBeInTheDocument();
    await expect(canvas.getByText("100 h")).toBeInTheDocument();
  },
};

/** "Set default for everyone" asks first, naming whom it changes and that the log records it. */
export const SetDefault: Story = {
  args: { onReading: fn() },
  render: (args) => (
    <ConfirmDefault
      open
      onOpenChange={() => {}}
      what="insight"
      chose="The measure, slice, segment, and display you chose"
      whom={{ whom: "everyone who opens Open purchases in Purchasing", shared: true }}
      onConfirm={args.onReading}
    />
  ),
  play: async ({ canvasElement, args, userEvent }) => {
    const dialog = within(canvasElement.ownerDocument.body).getByRole("alertdialog");
    await expect(dialog).toHaveTextContent("everyone who opens Open purchases in Purchasing");
    await expect(dialog).toHaveTextContent("recorded in the audit log");
    await userEvent.click(within(dialog).getByRole("button", { name: "Set as default" }));
    await expect(args.onReading).toHaveBeenCalled();
  },
};

/** Bars split by timeliness in their fixed colours, the table naming each. */
export const Counts: Story = {
  render: (args) => (
    <>
      <BarChart insight={counts} selected={null} onMark={args.onMark} />
      <InsightTable insight={counts} selected={null} onMark={args.onMark} />
    </>
  ),
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByRole("columnheader", { name: "Overdue" })).toBeVisible();
    await userEvent.click(canvas.getAllByRole("button", { name: "1" })[1] as HTMLElement);
    await expect(args.onMark).toHaveBeenCalledWith({ group: "budget", segment: "overdue" });
  },
};

/** A duration as a table: each percentile, and how many lie over the highest. */
export const DurationTable: Story = {
  render: (args) => <InsightTable insight={durations} selected={null} onMark={args.onMark} />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("columnheader", { name: "Over 90th" })).toBeVisible();
    await expect(canvas.getByText("11 h")).toBeVisible();
  },
};

/** Opened and closed, counted from the start, every week drawn. */
export const History: Story = {
  render: () => (
    <>
      <BurnUp insight={history} />
      <InsightTable insight={history} selected={null} onMark={fn()} />
    </>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("img", { name: /Opened 12 and closed 9/ })).toBeVisible();
  },
};

/** The rows behind a mark, each a link to its case, and the way to the list they make. */
export const Drilled: Story = {
  render: (args) => (
    <DrillList
      insight={counts}
      mark={{ group: "budget", segment: "on_time" }}
      projectSlug="purchasing"
      onOpenList={args.onOpenList}
      onClear={args.onClear}
    />
  ),
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByText("Budget review · Decided on time: 3 steps")).toBeVisible();
    await expect(canvas.getAllByRole("link")).toHaveLength(3);
    await userEvent.click(canvas.getByRole("button", { name: "Clear" }));
    await expect(args.onClear).toHaveBeenCalled();
  },
};

/** A kept run: who computed it, over how many rows, and Replay, with the replay's sentence. */
export const Kept: Story = {
  render: (args) => (
    <KeptRun
      insight={durations}
      run={{
        kept: {
          id: "run",
          project_id: "p",
          actor: { id: "a", name: "Avery Admin" },
          channel: "web",
          why: "kept",
          spec: {
            project_id: "p",
            filter: { and: [] },
            q: null,
            measure: durations.measure,
            slice: null,
            segment: null,
            bucket: null,
            percentiles: [50, 90],
            since: null,
            drill: null,
          },
          spec_hash: "s",
          filter_words: "every row",
          as_of: durations.as_of,
          basis: { permissions: ["project.read"], read: "all", actor_id: "a" },
          permission: null,
          row_ids: ["p1", "p2"],
          result: durations,
          result_hash: "r",
          code_version: "development",
          replays_run_id: null,
          computed_at: durations.computed_at,
        },
        replayed: "Replayed: same 2 decisions, same numbers.",
        replaying: false,
        onReplay: args.onReplay,
      }}
    />
  ),
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByText(/by Avery Admin over 2 rows/)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Replay" }));
    await expect(args.onReplay).toHaveBeenCalled();
  },
};

const input = { project_id: "p", measure: "time_to_decide" } as const;

/** The pane on a reading, its other parts at rest. */
const paneOn = (
  reading: Reading,
  read: ReturnType<NonNullable<Parameters<typeof InsightsPane>[0]["input"]>>,
  args: {
    onReading: (reading: Reading) => void;
    onClose?: () => void;
    onDrill?: Parameters<typeof InsightsPane>[0]["onDrill"];
  },
  menu: Parameters<typeof InsightsPane>[0]["menu"] = [],
  drill?: Parameters<typeof InsightsPane>[0]["drill"],
) => (
  <InsightsPane
    projectSlug="purchasing"
    reading={reading}
    onReading={args.onReading}
    input={() => read}
    attributes={[]}
    menu={menu}
    run={{ kept: null, replayed: null, replaying: false, onReplay: fn() }}
    onOpenCase={fn()}
    onOpenList={fn()}
    drill={drill}
    onDrill={args.onDrill ?? fn()}
    onClose={args.onClose ?? fn()}
  />
);

/** Cases by stage, counted: what the pane opens on (RL-11). */
const byStage: Insight = drilled({
  ...counts,
  measure: "cases",
  subject: "cases",
  slice: { key: "stage", name: "Stage" },
  segment: null,
  segments: [],
  groups: [
    { key: "review", name: "Review", count: 17, segments: [], percentiles: [], under: [], over: 0 },
    {
      key: "decision",
      name: "Decision",
      count: 9,
      segments: [],
      percentiles: [],
      under: [],
      over: 0,
    },
  ],
  points: [],
  total: 26,
  number: 26,
  coverage: { ...base.coverage, note: "Counted over 26 cases you can read now." },
});
const stageInput = { project_id: "p", measure: "cases", slice: "stage" } as const;
const reviewDrill = { field: "stage", op: "any_of" as const, value: ["review"] };

/** The pane: three choices, the display, the reading, its table, and one coverage line. */
export const Pane: Story = {
  parameters: { queries: [[keys.insight("p", input), durations]] },
  render: (args) =>
    paneOn({ measure: "time_to_decide" }, input, args, [{ label: "Keep this run", run: fn() }]),
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByLabelText("Measure")).toHaveValue("time_to_decide");
    await expect(canvas.getByText("Counted over 39 decisions you can read now.")).toBeVisible();
    await userEvent.click(canvas.getByRole("radio", { name: "Table" }));
    await expect(args.onReading).toHaveBeenCalledWith({
      measure: "time_to_decide",
      display: "table",
    });
    await userEvent.click(canvas.getByRole("button", { name: "Close insights" }));
    await expect(args.onClose).toHaveBeenCalled();
  },
};

/**
 * Graph, Table and Number are one choice, "Show as": radios under its legend, so a screen reader
 * says which is chosen and of how many, and the arrow keys move it (quality sweep f-21).
 */
export const ShowAsIsOneChoice: Story = {
  name: "Show as is one choice",
  parameters: { queries: [[keys.insight("p", input), durations]] },
  render: (args) => paneOn({ measure: "time_to_decide" }, input, args),
  play: async ({ canvas, args, userEvent }) => {
    const showAs = within(canvas.getByRole("group", { name: "Show as" }));
    const graph = showAs.getByRole("radio", { name: "Graph" });
    await expect(graph).toBeChecked();
    await expect(showAs.getAllByRole("radio")).toHaveLength(3);
    graph.focus();
    await userEvent.keyboard("{ArrowRight}");
    await expect(args.onReading).toHaveBeenCalledWith({
      measure: "time_to_decide",
      display: "table",
    });
  },
};

/** A measure that reads nothing yet says why. */
export const Later: Story = {
  parameters: {
    queries: [
      [
        keys.insight("p", { project_id: "p", measure: "sampled_disagreed" }),
        {
          ...counts,
          measure: "sampled_disagreed",
          subject: "decisions",
          groups: [],
          segments: [],
          segment: null,
          points: [],
          total: 0,
          number: 0,
          note: "No agent decision has been sampled yet; sampling comes with agents.",
        },
      ],
    ],
  },
  render: (args) =>
    paneOn(
      { measure: "sampled_disagreed" },
      { project_id: "p", measure: "sampled_disagreed" },
      args,
    ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/sampling comes with agents/)).toBeVisible();
  },
};

/** The Project's processes, whose stages time in stage offers. */
const processQueries = [
  [processList(PROJECT_ID).queryKey, page([processListItem()])],
  purchaseProcessQuery(),
] as const;
const staged = {
  project_id: PROJECT_ID,
  measure: "time_in_stage" as const,
  stages: ["review"],
};

/**
 * Time in stage (CMP-9), as Linear's Time in status: the stages it reads in a menu that names the
 * ones chosen, a dot per case with the median and the 90th; unticking the last asks for one.
 */
export const TimeInStage: Story = {
  parameters: {
    queries: [
      ...processQueries,
      [
        keys.insight(PROJECT_ID, staged),
        {
          ...durations,
          measure: "time_in_stage",
          subject: "cases",
          slice: { key: "process", name: "Process" },
          coverage: { ...base.coverage, note: "Counted over 6 cases you can read now." },
        },
      ],
    ],
  },
  render: (args) => paneOn({ measure: "time_in_stage", stages: ["review"] }, staged, args),
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByLabelText("Measure")).toHaveValue("time_in_stage");
    const stages = await canvas.findByRole("button", { name: "Stages Sentinel review" });
    await expect(canvas.getByText("Counted over 6 cases you can read now.")).toBeVisible();
    await userEvent.click(stages);
    const menu = within(document.body);
    const review = await menu.findByRole("menuitemcheckbox", { name: "Sentinel review" });
    await stable(review);
    await expect(review).toBeChecked();
    await userEvent.click(review);
    await expect(args.onReading).toHaveBeenCalledWith({ measure: "time_in_stage" });
    // Ticking keeps the menu open, as Linear's does; Escape closes it on its button.
    await stable(await menu.findByRole("menuitemcheckbox", { name: "Sentinel review" }));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(stages).toHaveFocus());
  },
};

/** Time in stage with none chosen reads nothing and says what to do, as Linear's does. */
export const TimeInNoStage: Story = {
  parameters: { queries: [...processQueries] },
  render: (args) =>
    paneOn(
      { measure: "time_in_stage" },
      { project_id: PROJECT_ID, measure: "time_in_stage" },
      args,
    ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Choose at least one stage.")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Stages None chosen" })).toBeVisible();
  },
};

/**
 * A bar of cases filters the list at once, named as the bar is, with no second list in the pane
 * (RL-11, Linear's); pressed again it clears; the measures are offered in plain groups.
 */
export const BarFiltersTheList: Story = {
  parameters: { queries: [[keys.insight("p", stageInput), byStage]] },
  render: (args) => paneOn({ measure: "cases", slice: "stage" }, stageInput, args),
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByLabelText("Measure")).toHaveValue("cases");
    await expect(canvas.getByLabelText("Slice")).toHaveValue("stage");
    const measures = canvas.getByLabelText("Measure");
    await expect(
      [...measures.querySelectorAll("optgroup")].map((g) => g.getAttribute("label")),
    ).toEqual(["Counts", "Speed", "Outcomes", "Over time", "Quality checks"]);
    const [review] = canvas.getAllByRole("button", { name: /^Review/ });
    await userEvent.click(review as HTMLElement);
    await expect(args.onDrill).toHaveBeenCalledWith(reviewDrill);
    await expect(canvas.queryByRole("button", { name: "Show in the list" })).toBeNull();
  },
};

/** With the list narrowed to a bar, the bar is marked, and pressing it again clears the filter. */
export const BarMarked: Story = {
  parameters: { queries: [[keys.insight("p", stageInput), byStage]] },
  render: (args) => paneOn({ measure: "cases", slice: "stage" }, stageInput, args, [], reviewDrill),
  play: async ({ canvas, args, userEvent }) => {
    const [review] = canvas.getAllByRole("button", { name: /^Review/ });
    await expect(review).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(review as HTMLElement);
    await expect(args.onDrill).toHaveBeenCalledWith(null);
  },
};

/**
 * While the first reading is out, the pane's own bar says what it reads, at the top of the reading,
 * not "Loading the page" across the window (quality sweep f-26).
 */
export const LoadingNamesTheInsight: Story = {
  beforeEach: () => mockApi([[/GET .*\/insight\?/, held(() => json(200, durations))]]),
  render: (args) => paneOn({ measure: "time_to_decide" }, input, args),
  play: async ({ canvas }) => {
    const bar = await canvas.findByRole("progressbar", { name: "Loading the insight" });
    await expect(canvas.getByRole("region", { name: "Insights" })).toContainElement(bar);
    await expect(canvas.queryByRole("progressbar", { name: "Loading the page" })).toBeNull();
  },
};

/** A shared View the reader may change, whose default reading is `insight`. */
const sharedView = (insight?: Reading) => {
  const row = viewRow({
    id: "0190a000-0000-7000-8000-00000000e0a1",
    name: "Sentinel open purchases",
    is_shared: true,
  });
  const shared = { ...row, definition: { ...row.definition, ...(insight ? { insight } : {}) } };
  return { id: shared.id, name: shared.name, search: {}, row: shared };
};

/** The case list's Insights pane, open on the View's reading, its reads and writes `routes`. */
const beside = (view = sharedView()) => (
  <InsightsBeside
    project={purchasing()}
    view={view}
    search={{ insights: "open" }}
    display={listDefaults}
    fields={[]}
    go={fn()}
  >
    <div />
  </InsightsBeside>
);
const besideParameters = {
  queries: [
    [keys.session(), session()],
    [keys.viewPreferences(PROJECT_ID), { items: [] }],
  ],
};
const answered: Route = [/GET .*\/insight\?/, () => json(200, byStage)];

/** Opens the pane's menu and answers its item `name`. */
async function menuItem(
  canvas: ReturnType<typeof within>,
  userEvent: { click: (e: Element) => Promise<void> },
  name: string,
) {
  await userEvent.click(await canvas.findByRole("button", { name: "Insights options" }));
  return within(document.body).findByRole("menuitem", { name: new RegExp(`^${name}`) });
}

/**
 * Set default asks first, and waits for the server: "Sending" while the write is out, and a
 * refusal said inside the question, which stays open; asked again, the old refusal is gone
 * (quality sweep f-18).
 */
export const SetDefaultRefused: Story = {
  globals: wide,
  parameters: besideParameters,
  beforeEach: () =>
    mockApi([
      answered,
      [/^PATCH .*\/views\/[^?]+$/, held(() => json(409, failure("conflict", VIEW_CHANGED)))],
    ]),
  render: () => beside(),
  play: async ({ canvas, userEvent }) => {
    const ask = async () =>
      userEvent.click(await menuItem(canvas, userEvent, "Set default for everyone"));
    await ask();
    await setDefaultRefused("insight", userEvent, release, ask);
  },
};

/**
 * A run the server will not keep says its sentence, never "Kept this run." (quality sweep f-19).
 */
export const KeepThisRunRefused: Story = {
  globals: wide,
  parameters: besideParameters,
  decorators: [withToaster],
  beforeEach: () =>
    mockApi([
      answered,
      [/^POST .*\/query-runs$/, () => json(409, failure("conflict", KEEP_REFUSED))],
    ]),
  render: () => beside(),
  play: async ({ canvas, userEvent }) => {
    await keepRefusedBy(canvas, userEvent, "Keep this run");
    await expect(screen.queryByText("Kept this run.")).toBeNull();
  },
};

const KEEP_REFUSED = "Sentinel the run could not be kept.";

/** Presses `name` in the menu, its run refused: the server's sentence, said once. */
async function keepRefusedBy(
  canvas: ReturnType<typeof within>,
  userEvent: { click: (e: Element) => Promise<void> },
  name: string,
) {
  await canvas.findByRole("button", { name: /^Review/ });
  await userEvent.click(await menuItem(canvas, userEvent, name));
  await expect(await screen.findByText(KEEP_REFUSED)).toBeVisible();
  await settled();
  await expect(screen.getAllByText(KEEP_REFUSED)).toHaveLength(1);
}

/** The run the server keeps of `insight`, as `keep-query-run` answers it. */
const keptRun = (insight: Insight, id = "run-kept") => ({
  id,
  project_id: PROJECT_ID,
  actor: { id: "a", name: "Avery Admin" },
  channel: "web",
  why: "copied",
  spec: {
    project_id: PROJECT_ID,
    filter: { and: [] },
    q: null,
    measure: insight.measure,
    slice: null,
    segment: null,
    bucket: null,
    percentiles: [],
    since: null,
    drill: null,
  },
  spec_hash: "s",
  filter_words: "every row",
  as_of: insight.as_of,
  basis: { permissions: ["project.read"], read: "all", actor_id: "a" },
  permission: null,
  row_ids: [],
  result: insight,
  result_hash: "r",
  code_version: "development",
  replays_run_id: null,
  computed_at: insight.computed_at,
});

/**
 * A run the server will not keep, asked for by Copy link, says the server's sentence once and
 * nothing of the clipboard (quality web-9b, 3).
 */
export const CopyLinkRefusedKeep: Story = {
  ...KeepThisRunRefused,
  play: async ({ canvas, userEvent }) => {
    await keepRefusedBy(canvas, userEvent, "Copy link");
    await expect(screen.queryByText("The link could not be copied.")).toBeNull();
  },
};

/** What Copy link wrote to the clipboard, once each item's text resolved. */
const copied: string[] = [];

/**
 * Copy link writes the clipboard inside the press, the link promised while its run is kept, which
 * Safari asks of a copy; the link holds the reading, and the copy is said once kept (quality
 * web-9b, 3).
 */
export const CopyLinkInsideThePress: Story = {
  globals: wide,
  parameters: besideParameters,
  decorators: [withToaster],
  beforeEach: () => {
    copied.length = 0;
    mockApi([answered, [/^POST .*\/query-runs$/, held(() => json(201, keptRun(byStage)))]]);
  },
  render: () => beside(),
  play: async ({ canvas, userEvent }) => {
    const write = spyOn(navigator.clipboard, "write").mockImplementation(async ([item]) => {
      const blob = await item?.getType("text/plain");
      if (blob) copied.push(await blob.text());
    });
    const writeText = spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await canvas.findByRole("button", { name: /^Review/ });
    await userEvent.click(await menuItem(canvas, userEvent, "Copy link"));
    // Written while the run is still being kept.
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    await expect(copied).toEqual([]);
    release();
    await expect(await screen.findByText("Copied the link to this insight.")).toBeVisible();
    await expect(copied).toHaveLength(1);
    await expect(copied[0]).toContain("insights=");
    await expect(writeText).not.toHaveBeenCalled();
  },
};

/** The bodies Export CSV's runs were kept with. */
const keptBodies: Record<string, unknown>[] = [];

/**
 * While a changed reading is read, the pane keeps the last answer on screen, and Export CSV saves
 * that one: its run is kept of the reading shown, at that answer's instant, never of the reading
 * still being read (quality web-9b, 1).
 */
export const ExportKeepsTheReadingShown: Story = {
  globals: wide,
  parameters: besideParameters,
  beforeEach: () => {
    keptBodies.length = 0;
    mockApi([
      [/GET .*\/insight\?.*time_open/, held(() => json(200, byStage))],
      answered,
      // The reader's own reading stays as sent, its write never answered.
      [/^PATCH .*\/view-preferences$/, never],
      [
        /^POST .*\/query-runs$/,
        (_request, body) => {
          keptBodies.push(body);
          return json(201, keptRun(byStage));
        },
      ],
    ]);
  },
  render: () => beside(),
  play: async ({ canvas, userEvent }) => {
    await canvas.findByRole("button", { name: /^Review/ });
    await userEvent.selectOptions(canvas.getByLabelText("Measure"), "time_open");
    const exported = await menuItem(canvas, userEvent, "Export CSV");
    await expect(exported).not.toHaveAttribute("aria-disabled", "true");
    await expect(exported).not.toHaveTextContent("still loading");
    // The file saved, read from the Blob it is made of.
    const files = spyOn(URL, "createObjectURL");
    try {
      await userEvent.click(exported);
      await waitFor(() => expect(keptBodies).toHaveLength(1));
      await expect(keptBodies[0]).toMatchObject({
        measure: "cases",
        slice: "stage",
        as_of: byStage.as_of,
      });
      // The file holds the numbers of the run kept, the reading shown: cases by stage.
      await waitFor(() => expect(files).toHaveBeenCalledOnce());
      const [file] = files.mock.calls[0] ?? [];
      const csv = await (file as Blob).text();
      await expect(csv).toContain("Stage,Count\r\nReview,17\r\nDecision,9");
    } finally {
      files.mockRestore();
      release();
    }
  },
};

/**
 * What leaves the screen waits for the reading: Copy link, Keep this run and Export CSV say the
 * insight is still loading until it is read (quality sweep f-19).
 */
export const MenuWaitsForTheInsight: Story = {
  globals: wide,
  parameters: besideParameters,
  beforeEach: () => mockApi([[/GET .*\/insight\?/, held(() => json(200, byStage))]]),
  render: () => beside(),
  play: async ({ canvas, userEvent }) => {
    const keep = await menuItem(canvas, userEvent, "Keep this run");
    await expect(keep).toHaveAttribute("aria-disabled", "true");
    await expect(keep).toHaveTextContent("The insight is still loading.");
    for (const name of ["Copy link", "Export CSV"])
      await expect(
        within(document.body).getByRole("menuitem", { name: new RegExp(`^${name}`) }),
      ).toHaveTextContent("The insight is still loading.");
  },
};

/**
 * A reading that failed is not said to be loading still: the items say it could not be read. Its
 * heading stands under the pane's (quality web-9b, B).
 */
export const MenuAfterAFailedRead: Story = {
  globals: wide,
  parameters: besideParameters,
  beforeEach: () =>
    mockApi([
      [/GET .*\/insight\?/, () => json(500, failure("internal", "Sentinel the server failed."))],
    ]),
  render: () => beside(),
  play: async ({ canvas, userEvent }) => {
    // Headed under the pane's own heading, Insights (level 2).
    await canvas.findByRole(
      "heading",
      { name: /The insight could not be/, level: 3 },
      { timeout: 5000 },
    );
    const keep = await menuItem(canvas, userEvent, "Keep this run");
    await expect(keep).toHaveAttribute("aria-disabled", "true");
    await expect(keep).not.toHaveTextContent("still loading");
    await expect(keep).toHaveTextContent("The insight could not be read.");
  },
};

/** The insight reads the story's pane sent. */
const reads: string[] = [];

/**
 * Time in stage with no stage chosen reads nothing, and the items say what to do, never that the
 * insight is still loading (quality sweep f-19).
 */
export const MenuAsksForAStage: Story = {
  globals: wide,
  parameters: { queries: [...besideParameters.queries, ...processQueries] },
  beforeEach: () => {
    reads.length = 0;
    mockApi([
      [
        /GET .*\/insight\?/,
        (request) => {
          reads.push(request.url);
          return json(400, failure("bad", "Sentinel choose a stage."));
        },
      ],
    ]);
  },
  render: () => beside(sharedView({ measure: "time_in_stage" })),
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText("Choose at least one stage.")).toBeVisible();
    const keep = await menuItem(canvas, userEvent, "Keep this run");
    await expect(keep).toHaveTextContent("Choose at least one stage.");
    await settled();
    await expect(reads).toEqual([]);
  },
};

/** Cases by the week of their last change, cut at 2,000 rows: one week holds 2,431 (R2-20). */
const byWeek: Insight = {
  ...byStage,
  slice: { key: "updated", name: "Last change" },
  bucket: "week",
  groups: [
    {
      key: "2026-10-05",
      name: "Week of 5 Oct",
      count: 2431,
      drill: {
        and: [
          { not: { field: "updated", op: "before", value: "2026-10-05T00:00:00.000Z" } },
          { field: "updated", op: "before", value: "2026-10-12T00:00:00.000Z" },
        ],
      },
      segments: [],
      percentiles: [],
      under: [],
      over: 0,
    },
  ],
  points: Array.from({ length: 2000 }, (_, i) => point(i + 1, "2026-10-05", null)),
  points_truncated: true,
  total: 2431,
  number: 2431,
};

/** The case lists a story's drill read. */
const listReads: string[] = [];

/**
 * A date bucket of an answer cut at 2,000 rows counts every row, as its bar does, offers Show in
 * the list by the server's drill, and lists its first rows from the case list (R2-20).
 */
export const ADrilledBucketCountsEveryRow: Story = {
  globals: wide,
  parameters: besideParameters,
  beforeEach: () => {
    listReads.length = 0;
    mockApi([
      [/GET .*\/insight\?/, () => json(200, byWeek)],
      [
        /GET .*\/cases\?/,
        held((request) => {
          listReads.push(decodeURIComponent(request.url));
          return json(200, {
            ...page([caseRow(7, { title: "Sentinel listed case" })]),
            total: null,
            group_totals: null,
            ...caseListExtras,
          });
        }),
      ],
    ]);
  },
  render: () => beside(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /^Week of 5 Oct/ }));
    await expect(
      await canvas.findByRole("heading", { name: "Week of 5 Oct: 2,431 cases" }),
    ).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Show in the list" })).toBeVisible();
    // While the rows are read, none is drawn and none is counted as more.
    await expect(
      await canvas.findByRole("progressbar", { name: "Loading the cases" }),
    ).toBeVisible();
    await expect(canvas.queryByText(/ more/)).toBeNull();
    release();
    await expect(await canvas.findByRole("link", { name: /Sentinel listed case/ })).toBeVisible();
    // One row drawn and 2,430 more: the mark's 2,431.
    await expect(canvas.getByText("2,430 more; show them in the list.")).toBeVisible();
    await expect(listReads).toHaveLength(1);
    await expect(listReads[0]).toContain(byWeek.as_of);
    await expect(listReads[0]).toContain("2026-10-12T00:00:00.000Z");
  },
};

/** A duration past the 2,000 rows an answer lists draws its lines and no dots, and says why (R2-20). */
export const TooManyToDraw: Story = {
  render: (args) => (
    <DotChart
      insight={{ ...durations, points_truncated: true }}
      selected={null}
      onMark={args.onMark}
      onOpen={args.onOpen}
    />
  ),
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("Too many to draw each one. Add filters to reduce the number of cases."),
    ).toBeVisible();
    await expect(canvas.queryAllByTitle(/^Case /)).toHaveLength(0);
    await expect(canvas.getByText("Median")).toBeVisible();
  },
};

/** Time to decide, its answer cut at 2,000 rows: Budget review holds 2,431 decisions. */
const durationsCut: Insight = {
  ...durations,
  groups: durations.groups.map((g) => (g.key === "budget" ? { ...g, count: 2431 } : g)),
  points_truncated: true,
};

/** The decisions lists a story's drill read. */
const decisionReads: string[] = [];

/**
 * A measure read from the history, cut at 2,000 rows, lists the answer's own rows behind a mark and
 * says the rest are cut, never the decisions list's, which holds rows the reading does not count
 * (R2-20 review, M1).
 */
export const ACutDurationListsItsOwnRows: Story = {
  globals: wide,
  parameters: besideParameters,
  beforeEach: () => {
    decisionReads.length = 0;
    mockApi([
      [/GET .*\/insight\?/, () => json(200, durationsCut)],
      [
        /GET .*\/decisions\?/,
        (request) => {
          decisionReads.push(request.url);
          return json(200, { ...page([]), total: null, coverage: null, filter_words: null });
        },
      ],
    ]);
  },
  render: () => beside(sharedView({ measure: "time_to_decide" })),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /^Budget review/ }));
    await expect(
      await canvas.findByRole("heading", { name: "Budget review: 2,431 decisions" }),
    ).toBeVisible();
    await expect(canvas.getAllByRole("link", { name: /^Case [1-4] / })).toHaveLength(4);
    await expect(
      canvas.getByText("2,427 more; the reading lists only its first 2,000 rows."),
    ).toBeVisible();
    await settled();
    await expect(decisionReads).toEqual([]);
  },
};

/** Where the stories' Show in the list went: the case list's next search. */
const went = fn();

/** A list with a filter of its own and a bar's drill chip, its Insights pane open beside it. */
const filteredSearch = {
  insights: "open",
  filter: { field: "title", op: "contains" as const, value: "Sentinel" },
  drill: reviewDrill,
};

/** The case list's own fields where the Project has no Attribute (`useCaseFields`). */
const caseFields = ["number", "title", "started", "finished", "updated"].map((k) =>
  fieldOf("cases", k),
);

/**
 * The pane beside a list `filteredSearch` narrows, which `went` follows, and the list's filter bar,
 * whose chips say the filter Show in the list leaves (R2-20 re-check, R1).
 */
function BesideFiltered({
  reading,
  fields = [],
  initial = filteredSearch,
}: {
  reading?: Reading;
  fields?: ListField[];
  initial?: CasesSearch;
}) {
  const [search, setSearch] = useState<CasesSearch>(initial);
  return (
    <InsightsBeside
      project={purchasing()}
      view={sharedView(reading)}
      search={search}
      display={listDefaults}
      fields={[]}
      go={(next) => {
        went(next);
        setSearch(next);
      }}
    >
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2 md:block md:border-b-0 md:p-0">
        <FilterBar
          projectId={PROJECT_ID}
          search={search}
          cleared={{}}
          go={setSearch}
          display={{
            display: listDefaults,
            onChange: () => {},
            differs: false,
            onReset: () => {},
            fields: [],
          }}
          fields={[...caseFields, ...fields]}
        />
        <p>Sentinel the case list</p>
      </div>
    </InsightsBeside>
  );
}

/** Cases by week of `field`, one week with its drill, the server's two conditions. */
const weekOf = (field: { key: string; name: string }): Insight => ({
  ...byStage,
  slice: field,
  bucket: "week",
  groups: [
    {
      key: "2026-10-05",
      name: "Week of 5 Oct",
      count: 3,
      drill: {
        and: [
          { not: { field: field.key, op: "before", value: "2026-10-05T00:00:00.000Z" } },
          { field: field.key, op: "before", value: "2026-10-12T00:00:00.000Z" },
        ],
      },
      segments: [],
      percentiles: [],
      under: [],
      over: 0,
    },
  ],
  points: [1, 2, 3].map((id) => point(id, "2026-10-05", null)),
  total: 3,
  number: 3,
});

/** "Other", the stages past the 50 shown: none of those shown, and some stage. */
const otherDrill = {
  and: [
    { field: "stage", op: "none_of" as const, value: ["review", "decision"] },
    { field: "stage", op: "is_not_empty" as const },
  ],
};
const withOther: Insight = {
  ...byStage,
  groups: [
    ...byStage.groups,
    {
      key: "\u0001other",
      name: "Other",
      count: 4,
      drill: otherDrill,
      segments: [],
      percentiles: [],
      under: [],
      over: 0,
    },
  ],
  points: [1, 2, 3, 4].map((id) => point(id, "\u0001other", null)),
};

/** The parts of a search's whole filter, its flat keys read back as conditions. */
const partsOf = (search: CasesSearch) => {
  const tree = treeOf(search);
  return tree === undefined ? [] : isAnd(tree) ? tree.and : [tree];
};

/**
 * In fullscreen, a mark that is not one value, pressed and then Show in the list, leaves fullscreen
 * and adds its drill to the list's filter as ordinary chips, beside the filter already there, the
 * bar's drill chip gone (owner question 12's default; R2-20 review, S3).
 */
const showsInTheList = (
  answer: Insight,
  mark: RegExp,
  chips: string[],
  fields: ListField[] = [],
): Story => ({
  globals: { viewport: { value: "desktop" } },
  parameters: {
    layout: "fullscreen",
    page: true,
    queries: [...besideParameters.queries, ...listQueries()],
  },
  beforeEach: () => {
    went.mockClear();
    mockApi([[/GET .*\/insight\?/, () => json(200, answer)]]);
  },
  // The reading the answer is of, so its Slice says what the chart shows.
  render: () => (
    <BesideFiltered
      reading={{
        measure: "cases",
        slice: answer.slice?.key,
        ...(answer.bucket ? { bucket: answer.bucket } : {}),
      }}
      fields={fields}
    />
  ),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await canvas.findByRole("button", { name: mark });
    await userEvent.click(await menuItem(canvas, userEvent, "Fullscreen"));
    await waitFor(() => expect(canvas.getByText("Sentinel the case list")).not.toBeVisible());
    const [bar] = canvas.getAllByRole("button", { name: mark });
    await userEvent.click(bar as HTMLElement);
    await userEvent.click(await canvas.findByRole("button", { name: "Show in the list" }));
    await expect(went).toHaveBeenCalledOnce();
    const [next] = went.mock.lastCall as [CasesSearch];
    await expect(next.drill).toBeUndefined();
    await expect(next.insights).toBe("open");
    const drill = answer.groups.find((g) => mark.test(g.name))?.drill as QueryFilter;
    await expect(partsOf(next)).toEqual(
      expect.arrayContaining([filteredSearch.filter, ...(isAnd(drill) ? drill.and : [drill])]),
    );
    await expect(partsOf(next)).not.toContainEqual(reviewDrill);
    await waitFor(() => expect(canvas.getByText("Sentinel the case list")).toBeVisible());
    // The filter bar says the filter in ordinary chips: the list's own, then the mark's. Every
    // chip is in the row, those out of its view too (`FilterBar`'s "+N").
    const said = () =>
      // Trimmed: a condition with no value ("Stage is not empty") ends with its space.
      [...canvasElement.querySelectorAll('[data-slot="button-group"]')].map((g) =>
        g.textContent?.trim(),
      );
    await waitFor(() => expect(said()).toEqual(chips));
  },
});

/**
 * In fullscreen, a mark whose chips the case list could not name lists its rows and offers no Show
 * in the list (R2-20 re-check): its rows are the answer's, all of them drawn.
 */
const listsItsRowsOnly = (answer: Insight, mark: RegExp, heading: string): Story => ({
  globals: wide,
  parameters: besideParameters,
  beforeEach: () => {
    mockApi([[/GET .*\/insight\?/, () => json(200, answer)]]);
  },
  render: () => beside(),
  play: async ({ canvas, userEvent }) => {
    await canvas.findByRole("button", { name: mark });
    await userEvent.click(await menuItem(canvas, userEvent, "Fullscreen"));
    const [bar] = canvas.getAllByRole("button", { name: mark });
    await userEvent.click(bar as HTMLElement);
    await expect(await canvas.findByRole("heading", { name: heading })).toBeVisible();
    await expect(canvas.getAllByRole("link", { name: /^Case [1-4] Vendor/ })).toHaveLength(
      answer.points.length,
    );
    await expect(canvas.queryByRole("button", { name: "Show in the list" })).toBeNull();
    await expect(canvas.queryByText(/ more/)).toBeNull();
  },
});

/** A week of Started, its two ends as the list's chips name them (web-16). */
export const ShowInTheListAddsAWeekOfStarted: Story = {
  ...showsInTheList(weekOf({ key: "started", name: "Started" }), /^Week of 5 Oct/, [
    "Title contains Sentinel",
    "Started on or after 5 Oct",
    "Started before 12 Oct",
  ]),
};

/** Cases by week of Ended, and those not yet ended, the empty value, whose chip no range names. */
const notEnded: Insight = {
  ...weekOf({ key: "finished", name: "Ended" }),
  groups: [
    {
      key: "",
      name: "Not ended",
      count: 2,
      drill: { field: "finished", op: "is_empty" },
      segments: [],
      percentiles: [],
      under: [],
      over: 0,
    },
  ],
  points: [1, 2].map((id) => point(id, "", null)),
  total: 2,
  number: 2,
};

/** The empty value of a time, cases not yet ended, lists its rows alone (R2-20 re-check, N-a). */
export const NotEndedListsItsRowsOnly: Story = {
  ...listsItsRowsOnly(notEnded, /^Not ended/, "Not ended: 2 cases"),
};

/** A week of Last change, its two conditions as they come, which its chips name. */
export const ShowInTheListAddsAWeekOfLastChange: Story = {
  ...showsInTheList(weekOf({ key: "updated", name: "Last change" }), /^Week of 5 Oct/, [
    "Title contains Sentinel",
    "Last change on or after 5 Oct",
    "Last change before 12 Oct",
  ]),
};

/** The purchase process with the two stages the reading shows, each named. */
const [processKey, processAnswer] = purchaseProcessQuery();
const namedStages = [
  processKey,
  {
    ...processAnswer,
    current_version: {
      ...processAnswer.current_version,
      definition: {
        ...purchaseDefinition,
        stages: [
          { id: "review", name: "Review", requirements: ["documents"], completesAt: "submitted" },
          { id: "decision", name: "Decision", requirements: ["budget"], completesAt: "approved" },
        ],
      },
    },
  },
] as const;

/** "Other", none of the stages shown and some stage, as the list's Stage chips name it (web-16). */
const otherInTheList = showsInTheList(withOther, /^Other/, [
  "Title contains Sentinel",
  "Stage is none of Review or Decision",
  "Stage is not empty",
]);
export const ShowInTheListAddsOther: Story = {
  ...otherInTheList,
  parameters: {
    ...otherInTheList.parameters,
    queries: [...besideParameters.queries, ...listQueries(), namedStages],
  },
};

/** A choice Attribute of the list's cases, Region, its two values the reading shows (web-19). */
const region: ListField = {
  key: "attribute:01a14000-0000-7000-8000-00000000b001",
  name: "Region",
  kind: "choice",
  many: true,
  options: [
    { id: "north", label: "North" },
    { id: "south", label: "South" },
    { id: "east", label: "East" },
  ],
};
/** A person Attribute of the list's cases, Reviewer, named from the directory (web-19). */
const reviewer: ListField = {
  key: "attribute:01a14000-0000-7000-8000-00000000b002",
  name: "Reviewer",
  kind: "person",
  many: false,
};

/** Cases by `field`, two values shown and "Other", the rest: none of those, and some value. */
const otherOf = (field: ListField, shown: [string, string][]): Insight => {
  const of = (key: string, name: string, count: number, drill: QueryFilter) => ({
    key,
    name,
    count,
    drill,
    segments: [],
    percentiles: [],
    under: [],
    over: 0,
  });
  return {
    ...byStage,
    slice: { key: field.key, name: field.name },
    groups: [
      ...shown.map(([key, name]) =>
        of(key, name, 5, { field: field.key, op: "any_of", value: [key] }),
      ),
      of("\u0001other", "Other", 4, {
        and: [
          { field: field.key, op: "none_of", value: shown.map(([key]) => key) },
          { field: field.key, op: "is_not_empty" },
        ],
      }),
    ],
    points: [1, 2, 3, 4].map((id) => point(id, "\u0001other", null)),
    total: 14,
    number: 14,
  };
};

/** "Other" of a choice Attribute, as the list's chips name it (web-19, X2). */
export const ShowInTheListAddsOtherOfAnAttribute: Story = {
  ...showsInTheList(
    otherOf(region, [
      ["north", "North"],
      ["south", "South"],
    ]),
    /^Other/,
    ["Title contains Sentinel", "Region is none of North or South", "Region is not empty"],
    [region],
  ),
};

/** "Other" of a person Attribute, each person named from the directory (web-19, X2). */
export const ShowInTheListAddsOtherOfAPerson: Story = {
  ...showsInTheList(
    otherOf(reviewer, [
      [people.ada.id, people.ada.name],
      [people.sam.id, people.sam.name],
    ]),
    /^Other/,
    [
      "Title contains Sentinel",
      "Reviewer is none of Ada Approver or Sam Lee",
      "Reviewer is not empty",
    ],
    [reviewer],
  ),
};

/** "Other" of a built-in slice but Stage lists its rows alone, as before (web-19, X2's scope). */
export const OtherOfProcessListsItsRowsOnly: Story = {
  ...listsItsRowsOnly(
    otherOf({ key: "process", name: "Process", kind: "choice", many: false }, [
      ["p1", "Purchase"],
      ["p2", "Grant"],
    ]),
    /^Other/,
    "Other: 4 cases",
  ),
};

/** Cases by `field`, and those with no value, the empty value, its drill "is empty". */
const emptyOf = (field: { key: string; name: string }, name: string): Insight => ({
  ...byStage,
  slice: field,
  groups: [
    {
      key: "",
      name,
      count: 2,
      drill: { field: field.key, op: "is_empty" },
      segments: [],
      percentiles: [],
      under: [],
      over: 0,
    },
  ],
  points: [1, 2].map((id) => point(id, "", null)),
  total: 2,
  number: 2,
});

const noStageInTheList = showsInTheList(
  emptyOf({ key: "stage", name: "Stage" }, "No stage"),
  /^No stage/,
  ["Title contains Sentinel", "Stage is empty"],
);
/** "No stage", the cases with none, as the list's Stage chip names it (web-19, X3). */
export const ShowInTheListAddsNoStage: Story = noStageInTheList;

/**
 * At 1280 the chip Show in the list adds is the row's last, and the older one does not fit beside
 * it: the row still starts on the added chip, with no part of the older one left before it, which
 * the browser's limit on scrolling would leave (quality web-19, 7).
 */
export const ShowInTheListStartsTheRowOnTheAddedChip: Story = {
  ...noStageInTheList,
  globals: wide,
  play: async (context) => {
    await noStageInTheList.play?.(context);
    const row = context.canvasElement.querySelector(".overflow-x-auto") as HTMLElement;
    await waitFor(() => {
      const added = row.lastElementChild as HTMLElement;
      expect(added.textContent?.trim()).toBe("Stage is empty");
      const gap = added.getBoundingClientRect().left - row.getBoundingClientRect().left;
      expect(Math.abs(gap)).toBeLessThanOrEqual(1);
      // Whole, its words not cut by the space the row took to start there.
      const words = added.querySelector(".truncate") as HTMLElement;
      expect(words.scrollWidth).toBeLessThanOrEqual(words.clientWidth);
    });
    // That space goes once the reader works in the row and it resizes.
    await context.userEvent.click(row);
    row.style.maxWidth = `${row.clientWidth - 20}px`;
    const spaced = () => [...row.children].filter((c) => (c as HTMLElement).style.marginInlineEnd);
    await waitFor(() => expect(spaced()).toEqual([]));
  },
};

/** The empty value of an Attribute lists its rows alone, as before (web-19, X3's scope). */
export const NoRegionListsItsRowsOnly: Story = {
  ...listsItsRowsOnly(emptyOf(region, "No region"), /^No region/, "No region: 2 cases"),
};

/** The list's own filter as a row full of chips: the title and four words more. */
const fullRow: CasesSearch = {
  ...filteredSearch,
  filter: {
    and: [
      filteredSearch.filter,
      ...["Alpha", "Bravo", "Charlie", "Delta"].map((word) => ({
        field: "title",
        op: "contains" as const,
        value: word,
      })),
    ],
  },
};

/**
 * Show in the list from fullscreen, beside a row full of chips at 1280: the list shows again and
 * the chips it adds come into view, the older ones folding into "+N" (quality web-19, 7, review
 * S1). Beside the pane the row is narrower than the two together, so the first starts the row,
 * whole, and "+N" holds the second with the older ones.
 */
export const ShowInTheListBringsItsChipsIntoView: Story = {
  globals: wide,
  parameters: {
    layout: "fullscreen",
    page: true,
    queries: [...besideParameters.queries, ...listQueries(), namedStages],
  },
  beforeEach: () => {
    went.mockClear();
    mockApi([[/GET .*\/insight\?/, () => json(200, withOther)]]);
  },
  render: () => <BesideFiltered reading={{ measure: "cases", slice: "stage" }} initial={fullRow} />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    await canvas.findByRole("button", { name: /^Other/ });
    await userEvent.click(await menuItem(canvas, userEvent, "Fullscreen"));
    await waitFor(() => expect(canvas.getByText("Sentinel the case list")).not.toBeVisible());
    const [bar] = canvas.getAllByRole("button", { name: /^Other/ });
    await userEvent.click(bar as HTMLElement);
    await userEvent.click(await canvas.findByRole("button", { name: "Show in the list" }));
    await waitFor(() => expect(canvas.getByText("Sentinel the case list")).toBeVisible());
    const row = canvasElement.querySelector(".overflow-x-auto") as HTMLElement;
    await waitFor(() => {
      const box = row.getBoundingClientRect();
      const [first, second] = [...row.children].slice(-2) as HTMLElement[];
      expect([first?.textContent?.trim(), second?.textContent?.trim()]).toEqual([
        "Stage is none of Review or Decision",
        "Stage is not empty",
      ]);
      const clear = first?.querySelector('[aria-label="Clear Stage"]') as HTMLElement;
      const at = (first as HTMLElement).getBoundingClientRect();
      expect(Math.abs(at.left - box.left)).toBeLessThanOrEqual(1);
      expect(clear.getBoundingClientRect().right).toBeLessThanOrEqual(box.right + 1);
      expect(clear.closest("[inert]")).toBeNull();
      // Every chip but the first added is in "+N": the older ones, and the second added.
      expect(
        canvas.getByRole("button", { name: `${row.children.length - 1} more filters` }),
      ).toBeVisible();
    });
  },
};
