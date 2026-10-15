import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import type { Output } from "@/lib/api";
import { checkAccuracy, processHealth } from "@/lib/tables";
import { accuracy, health, mockApi, never, PROCESS_ID, PROJECT_ID, tally } from "@/testing/stories";
import { CheckAccuracy, ProcessHealth as Health } from "./figures";

type Accuracy = Output<"get-check-accuracy">;
type HealthRead = Output<"get-process-health">;

const scored = tally({
  hits: 4,
  misses: 1,
  false_alarms: 0,
  not_scored: 3,
  clear_hits: 3,
  accuracy: 0.8,
  agreement_when_clear: 0.75,
  submissions: { ...tally().submissions, returned_without_asks: 2, accepted: 3 },
});
const vendorOnQuote: Accuracy["checks"][number] = {
  check_id: "vendor-on-quote",
  check_name: "Sentinel vendor on the quote",
  attached_to: "document_type",
  setting: "decide",
  proving: "Sentinel proving sentence.",
  figures: scored,
  by_version: [
    { process_version_id: "v1", version_number: 1, figures: tally() },
    { process_version_id: "v2", version_number: 2, figures: scored },
  ],
  by_model: [{ adapter: "fixture", model_name: "fixture", model_version: "1", figures: scored }],
};
/** One version and one model, as most checks run: no disclosure repeats the figures. */
const once: Accuracy["checks"][number] = {
  ...vendorOnQuote,
  check_id: "once",
  check_name: "Sentinel once",
  proving: null,
  by_version: vendorOnQuote.by_version.slice(1),
};
const documents: HealthRead["totals"]["requirements"][number] = {
  requirement_id: "documents",
  requirement_name: "Sentinel quote and justification",
  satisfied: 6,
  hours_to_satisfy: { median: 12.5, p90: 40 },
  hours_to_decide: { median: 6, p90: 30.5 },
  open: 2,
  open_hours: { median: 3, p90: 5, longest: 5 },
  overdue: 1,
  returnable: true,
  submitted: 5,
  returned_at_least_once: 2,
  returned_share: 0.4,
  top_asks: [
    { about: { document: "quote" }, label: "Sentinel quote", count: 3 },
    { about: { other: true }, label: "Something else", count: 1 },
  ],
};
const budget: HealthRead["totals"]["requirements"][number] = {
  ...documents,
  requirement_id: "budget",
  requirement_name: "Sentinel budget review",
  satisfied: 0,
  hours_to_satisfy: { median: null, p90: null },
  hours_to_decide: { median: null, p90: null },
  open: 0,
  open_hours: { median: null, p90: null, longest: null },
  overdue: 0,
  returnable: false,
  submitted: null,
  returned_at_least_once: null,
  returned_share: null,
  top_asks: null,
};
const reads = (a: Accuracy, h: HealthRead) => [
  [checkAccuracy(PROJECT_ID, PROCESS_ID).queryKey, a],
  [processHealth(PROJECT_ID, PROCESS_ID).queryKey, h],
];

const meta = {
  title: "Process/Figures",
  component: CheckAccuracy,
  args: { projectId: PROJECT_ID, processId: PROCESS_ID },
  parameters: { queries: reads(accuracy(), health()) },
  render: (args) => (
    <div className="flex max-w-3xl flex-col gap-6 p-4">
      <CheckAccuracy {...args} />
      <Health {...args} />
    </div>
  ),
} satisfies Meta<typeof CheckAccuracy>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Before any check runs on a case or any case starts, each part says so. */
export const NoRunsYet: Story = {
  name: "No runs yet",
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No check has run on a case yet.")).toBeVisible();
    await expect(canvas.getByText("No case has started on this process yet.")).toBeVisible();
    await expect(canvas.queryByText("What changed in the last four weeks")).toBeNull();
  },
};

/**
 * A check's figures as the read gives them: under the sentence that says what they count, its
 * setting, its rates as whole percents, then its scores and the returns without asks beside them,
 * the proving sentence, and per version and per model behind a disclosure, which a check that ran
 * under one of each leaves out.
 */
export const Figures: Story = {
  parameters: { queries: reads(accuracy([vendorOnQuote, once]), health()) },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText(/^How often reviewers agreed with each check:/)).toBeVisible();
    const [first, second] = within(canvas.getByRole("list", { name: "Checks" })).getAllByRole(
      "listitem",
    );
    const check = within(first as HTMLElement);
    await expect(
      check.getByRole("heading", { name: "Sentinel vendor on the quote" }),
    ).toBeVisible();
    const facts = check
      .getAllByRole("term")
      .map((t) => [t.textContent, t.nextSibling?.textContent]);
    await expect(facts.slice(0, 9)).toEqual([
      ["Setting", "Decide"],
      ["Accuracy", "80%"],
      ["Agreement when clear", "75%"],
      ["Hits", "4"],
      ["Misses", "1"],
      ["False alarms", "0"],
      ["Not scored", "3"],
      ["From the sample", "0"],
      ["Returned without asks", "2"],
    ]);
    await expect(check.getByText("Sentinel proving sentence.")).toBeVisible();
    await expect(check.queryByRole("region", { name: "Version 2" })).toBeNull();
    await userEvent.click(check.getByRole("button", { name: "By version and model" }));
    await expect(check.getByRole("region", { name: "Version 2" })).toBeVisible();
    await expect(check.getByRole("region", { name: "fixture, fixture 1" })).toBeVisible();
    await expect(
      within(second as HTMLElement).queryByRole("button", { name: "By version and model" }),
    ).toBeNull();
  },
};

/**
 * The process's health: per requirement its hours, open and overdue, how often it was returned and
 * what was asked for most; one no return names says nothing of returns; and the cases waiting per stage.
 */
export const ProcessHealth: Story = {
  name: "Health",
  parameters: {
    queries: reads(
      accuracy(),
      health({
        cases: 7,
        requirements: [documents, budget],
        stages: [{ stage_id: "review", stage_name: "Sentinel review", cases_waiting: 2 }],
      }),
    ),
  },
  play: async ({ canvas }) => {
    const rows = within(canvas.getByRole("list", { name: "Requirements" })).getAllByRole(
      "listitem",
    );
    const first = within(rows[0] as HTMLElement);
    for (const [term, value] of [
      ["Hours to satisfy, median and 90th", "12.5 h and 40 h"],
      ["Hours to decide, median and 90th", "6 h and 30.5 h"],
      ["Hours open, median, 90th, and longest", "3 h, 5 h, and 5 h"],
      ["Open", "2"],
      ["Overdue", "1"],
      ["Returned after a submission", "40% of case requirements"],
    ] as const)
      await expect(first.getByText(term).nextSibling).toHaveTextContent(value);
    await expect(first.getByText("Sentinel quote")).toBeVisible();
    await expect(first.getByText("Something else")).toBeVisible();
    const second = within(rows.at(-1) as HTMLElement);
    for (const term of [
      "Hours to satisfy, median and 90th",
      "Hours to decide, median and 90th",
      "Hours open, median, 90th, and longest",
    ])
      await expect(second.getByText(term).nextSibling).toHaveTextContent("None");
    await expect(second.queryByText("Returned after a submission")).toBeNull();
    const waiting = within(canvas.getByRole("region", { name: "Cases waiting" }));
    await expect(waiting.getByText("Sentinel review").nextSibling).toHaveTextContent("2");
  },
};

/**
 * What changed in the last four weeks, first under the health: each measure now, then what it was
 * in the four weeks before, plain, with no arrow or colour; a figure with nothing before says so.
 */
export const WhatChanged: Story = {
  name: "What changed",
  parameters: {
    queries: reads(
      accuracy(),
      health(
        { cases: 7, requirements: [documents] },
        {
          before: {
            judgements: 9,
            hours_to_decide: { median: 31, p90: 70.5 },
            cases_judged: 5,
            cases_returned: 2,
            returned_share: 0.4,
            naming_evidence: 9,
            opened_evidence: 3,
            opened_evidence_share: 1 / 3,
          },
          after: {
            judgements: 12,
            hours_to_decide: { median: 24, p90: 52 },
            cases_judged: 6,
            cases_returned: 2,
            returned_share: 1 / 3,
            naming_evidence: 12,
            opened_evidence: 11,
            opened_evidence_share: 11 / 12,
            citing_page: 3,
            drafts: {
              sent_as_is: 3,
              edited: 1,
              discarded: 0,
              hours_to_resolve: { median: 0.5, p90: 4 },
            },
          },
        },
      ),
    ),
  },
  play: async ({ canvas }) => {
    const changed = within(
      canvas.getByRole("region", { name: "What changed in the last four weeks" }),
    );
    for (const [term, value] of [
      ["Review and approval decisions", "12, from 9"],
      ["Hours to decide, median", "24 h, from 31 h"],
      ["Hours to decide, 90th", "52 h, from 70.5 h"],
      ["Cases returned", "33%, from 40%"],
      ["Evidence opened before deciding", "92%, from 33%"],
      ["Decisions citing a page", "3, from 0"],
      ["Drafts sent as is, edited, and discarded", "3, 1, and 0, from 0, 0, and 0"],
    ] as const)
      await expect(changed.getByText(term).nextSibling).toHaveTextContent(value);
  },
};

/** The first four weeks of a process: nothing before them, so each figure says none before. */
export const WhatChangedFirstWeeks: Story = {
  name: "What changed, first weeks",
  parameters: {
    queries: reads(
      accuracy(),
      health(
        { cases: 2, requirements: [documents] },
        { after: { judgements: 2, hours_to_decide: { median: 4, p90: 6 }, returned_share: 0 } },
      ),
    ),
  },
  play: async ({ canvas }) => {
    const changed = within(
      canvas.getByRole("region", { name: "What changed in the last four weeks" }),
    );
    await expect(changed.getByText("Hours to decide, median").nextSibling).toHaveTextContent(
      "4 h, none before",
    );
    await expect(changed.getByText("Cases returned").nextSibling).toHaveTextContent(
      "0%, none before",
    );
  },
};

/** While the reads are out, a placeholder stands in each part. */
export const Loading: Story = {
  parameters: { queries: [] },
  beforeEach: () => mockApi([[/GET .*\/(check-accuracy|health)/, never]]),
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelectorAll('[aria-busy="true"]')).toHaveLength(2);
  },
};
