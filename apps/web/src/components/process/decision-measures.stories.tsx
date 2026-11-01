import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { processHealth } from "@/lib/tables";
import { health, mockApi, never, PROCESS_ID, PROJECT_ID } from "@/testing/stories";
import { DecisionMeasures } from "./decision-measures";

const reads = (h: ReturnType<typeof health>) => [
  [processHealth(PROJECT_ID, PROCESS_ID).queryKey, h],
];

const meta = {
  title: "Process/How decisions are going",
  component: DecisionMeasures,
  args: { projectId: PROJECT_ID, projectSlug: "purchasing", processId: PROCESS_ID },
  parameters: {
    queries: reads(
      health(
        { cases: 47 },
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
            cases_judged: 20,
            cases_returned: 2,
            returned_share: 0.1,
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
  render: (args) => (
    <div className="max-w-3xl p-4">
      <DecisionMeasures {...args} />
    </div>
  ),
} satisfies Meta<typeof DecisionMeasures>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The value in each window, the weeks named in the header, the count behind each share. */
const valuesOf = (canvas: HTMLElement, label: string) =>
  [...(within(canvas).getByRole("rowheader", { name: label }).parentElement?.children ?? [])].map(
    (c) => c.textContent,
  );

/**
 * A table of the last four weeks, the four before, and the change, with the dates in its header,
 * the count behind each share, the Drafts in three rows, each measure opening its Insight, and the
 * server's line saying what it counted over, then the process's cases. Text only: no arrow, colour,
 * or chart.
 */
export const Figures: Story = {
  play: async ({ canvas, canvasElement }) => {
    const table = within(canvas.getByRole("table"));
    await expect(
      table.getByRole("columnheader", { name: /Last 4 weeks.*3 Sept to 1 Oct/ }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: /4 weeks before.*6 Aug to 3 Sept/ }),
    ).toBeVisible();
    await expect(valuesOf(canvasElement, "Hours to decide, median")).toEqual([
      "Hours to decide, median",
      "24 h4 weeks before: 31 h",
      "31 h",
      "−7 h",
    ]);
    await expect(valuesOf(canvasElement, "Cases returned")[2]).toBe("40% · 2 of 5 cases");
    await expect(valuesOf(canvasElement, "Evidence opened before deciding")[3]).toBe("+59 points");
    for (const label of ["Drafts sent as is", "Drafts edited", "Drafts discarded"])
      await expect(table.getByRole("rowheader", { name: label })).toBeVisible();
    // What it counted over is the server's sentence, worded as every case query's coverage.
    await expect(canvas.getByText(/^Counted over 47 cases you can read now, as of /)).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Show the cases" })).toHaveAttribute(
      "href",
      expect.stringContaining("process_id="),
    );
    // A measure opens its Insight, one click from its number; one with none stays text.
    await expect(table.getByRole("link", { name: "Cases returned" })).toHaveAttribute(
      "href",
      expect.stringContaining("insights="),
    );
    await expect(table.queryByRole("link", { name: "Decisions citing a page" })).toBeNull();
  },
};

/**
 * The first weeks of a process: the weeks before had nothing, so the table says so once in its
 * caption and leaves out their column and the change (AU-6).
 */
export const FirstWeeks: Story = {
  name: "First weeks",
  parameters: {
    queries: reads(
      health(
        { cases: 2 },
        { after: { judgements: 2, hours_to_decide: { median: 4, p90: 6 }, cases_judged: 2 } },
      ),
    ),
  },
  play: async ({ canvasElement }) => {
    await expect(valuesOf(canvasElement, "Hours to decide, median")).toEqual([
      "Hours to decide, median",
      "4 h",
    ]);
    await expect(canvasElement.querySelector("caption")).toHaveTextContent(
      /^Nothing to compare: the 4 weeks before, .+, had no decisions\.$/,
    );
    await expect(
      within(canvasElement).queryByRole("columnheader", { name: /4 weeks before/ }),
    ).toBeNull();
  },
};

/** Before any case starts there is nothing to say, so the section is left out. */
export const NoCase: Story = {
  name: "No case",
  parameters: { queries: reads(health()) },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("heading", { name: "How decisions are going" })).toBeNull();
  },
};

/** While the read is out, a placeholder stands in. */
export const Loading: Story = {
  parameters: { queries: [] },
  beforeEach: () => mockApi([[/GET .*\/health/, never]]),
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelectorAll('[aria-busy="true"]')).toHaveLength(1);
    // Said as a person says it: a noun after "Loading the", never a clause (clarity critique).
    await expect(canvasElement.querySelector('[aria-busy="true"] .sr-only')).toHaveTextContent(
      "Loading the decision figures",
    );
  },
};
