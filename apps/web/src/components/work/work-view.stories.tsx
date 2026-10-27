import type { AssignmentListItem, CaseDetail, EvidenceItem } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useState } from "react";
import { expect, screen, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { commentList } from "@/lib/tables";
import { commandResult, failure, json } from "@/testing/fixtures";
import {
  assignmentRow,
  caseQueries,
  comment,
  documentVersion,
  mockApi,
  never,
  people,
  previews,
  projectsQuery,
  quotePdf,
  storyCase,
  textRendition,
} from "@/testing/stories";
import { WorkView } from "./work-view";

const rows = [assignmentRow(32), assignmentRow(33), assignmentRow(34)];
const first = rows[0] as AssignmentListItem;
const choose = (row: AssignmentListItem) => `/?case=${row.case_id}&requirement=approval`;
const outcomes = [
  { name: "Approve", effect: "satisfies" as const, rationaleRequired: false },
  { name: "Return", effect: "returns" as const, rationaleRequired: true },
  { name: "Reject", effect: "rejects" as const, rationaleRequired: true },
];

/** The case of row `n`, its approval waiting on the reader, Ada Approver. */
function paneCase(
  n: number,
  approval: Partial<CaseDetail["evaluation"]["requirements"][number]> = {},
) {
  const row = assignmentRow(n);
  const base = storyCase();
  return storyCase({
    case: { ...base.case, id: row.case_id, number: n },
    title: row.case_title,
    evaluation: {
      requirements: base.evaluation.requirements.map((r) => {
        if (r.id === "approval")
          return {
            ...r,
            status: "open" as const,
            waitingOn: [people.ada.id],
            eligible: [people.ada.id],
            outcomes,
            explanation: `Sentinel Approval ${n} explanation.`,
            ...approval,
          };
        return r.id === "budget"
          ? { ...r, status: "satisfied" as const, waitingOn: [], overdue: false, dueSentence: null }
          : r;
      }),
      headline: `Sentinel waiting on you for Approval ${n}.`,
      waitingOnYou: ["approval"],
      actions: [
        {
          command: "decide",
          requirementId: "approval",
          outcomes: outcomes.map((o) => o.name),
          authority: "eligibility",
        },
      ],
    },
  });
}

const caseSeeds = rows.map((row) => [keys.caseDetail(row.case_id), paneCase(row.case_number)]);
const getCase = /^GET .*\/projects\/[^/]+\/cases\/[0-9a-f-]+$/;

const meta = {
  title: "My work/Split",
  component: WorkView,
  parameters: {
    layout: "fullscreen",
    queries: [projectsQuery(), ...caseQueries(), ...caseSeeds],
  },
  globals: { viewport: { value: "wide" } },
  args: { rows, total: rows.length },
  beforeEach: () => mockApi([previews]),
  decorators: [
    (Story) => (
      <main id="main" tabIndex={-1} className="flex h-svh flex-col">
        <Story />
      </main>
    ),
  ],
} satisfies Meta<typeof WorkView>;
export default meta;
type Story = StoryObj<typeof meta>;

const links = (canvas: ReturnType<typeof within>) =>
  within(canvas.getByRole("region", { name: "Waiting on you" })).getAllByRole("link");
const pane = (canvas: ReturnType<typeof within>, n: number) =>
  canvas.findByRole("region", { name: `Case ${n}` });

/**
 * Nothing is chosen on arrival: the pane says in its centre how many wait, and no row is current.
 */
export const NothingSelected: Story = {
  name: "Nothing selected",
  play: async ({ canvas }) => {
    const count = canvas.getByText("3 waiting on you");
    await expect(count).toBeVisible();
    const box = count.getBoundingClientRect();
    const column = (count.closest(".justify-center") as HTMLElement).getBoundingClientRect();
    await expect(
      Math.abs(box.top + box.height / 2 - (column.top + column.height / 2)),
    ).toBeLessThan(60);
    for (const link of links(canvas)) await expect(link).not.toHaveAttribute("aria-current");
    await expect(links(canvas)[0]).toHaveAttribute("href", choose(first));
  },
};

/** The row the address chooses is current, and its case and decision show beside the list. */
export const Selected: Story = {
  parameters: { url: choose(first) },
  play: async ({ canvas }) => {
    await expect(links(canvas)[0]).toHaveAttribute("aria-current", "page");
    await expect(links(canvas)[1]).not.toHaveAttribute("aria-current");
    const shown = within(await pane(canvas, 32));
    await expect(shown.getByText("Sentinel case title 32")).toBeVisible();
    // Only the approval waits, which its explanation says, so the headline is not said again.
    await expect(await shown.findByText("Sentinel Approval 32 explanation.")).toBeVisible();
    await expect(shown.queryByText("Sentinel waiting on you for Approval 32.")).toBeNull();
    await expect(shown.getByText("30,000.00 USD")).toBeVisible();
    await expect(await shown.findByRole("heading", { level: 2, name: "Approval" })).toBeVisible();
    await expect(shown.getByRole("link", { name: "Open case" })).toHaveAttribute(
      "href",
      `/projects/purchasing/cases/${first.case_id}?requirement=approval`,
    );
    // The case page's own controls stay there.
    await expect(shown.queryByRole("link", { name: "Close" })).toBeNull();
    await expect(shown.queryByRole("button", { name: /actions/i })).toBeNull();
    await expect(await shown.findByText("Sentinel confirm Approve.")).toBeVisible();
  },
};

/**
 * The pane has a header bar, Linear's: the case's number and process, then the way to the case;
 * once shown, the decision is in view, scrolled to under the case's facts and evidence.
 */
export const PaneLandsOnTheDecision: Story = {
  name: "Pane lands on the decision",
  parameters: { url: choose(first) },
  play: async ({ canvas }) => {
    const shown = within(await pane(canvas, 32));
    await expect(await shown.findByText("Sentinel confirm Approve.")).toBeVisible();
    const decision = document.getElementById("decision") as HTMLElement;
    await waitFor(() =>
      expect(decision.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight),
    );
    await expect(decision.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
    const header = shown.getByText("Case 32").closest("[data-slot=pane-header]") as HTMLElement;
    await expect(within(header).getByRole("navigation", { name: "Pane" })).toHaveTextContent(
      "Case 32",
    );
    await expect(within(header).getByRole("link", { name: "Open case" })).toBeVisible();
  },
};

/** The case of row 32, its approval a pool the reader may take, for a delegator. */
const pooled = (() => {
  const detail = paneCase(32);
  const decide = detail.evaluation.actions[0] as CaseDetail["evaluation"]["actions"][number];
  return {
    ...detail,
    evaluation: {
      ...detail.evaluation,
      actions: [
        { ...decide, authority: "delegation" as const, onBehalfOf: people.sam.id },
        {
          command: "claim-assignment",
          requirementId: "approval",
          authority: "eligibility" as const,
        },
      ],
    },
  };
})();

/**
 * In the pane, what the requirement itself offers works as on the case page (2): Take, and the
 * decision for a delegator; its actions menu, override among them, stays behind "Open case".
 */
export const PaneTakeAndDelegation: Story = {
  name: "Pane, take and decide for a delegator",
  parameters: {
    url: choose(first),
    queries: [
      projectsQuery(),
      ...caseQueries(),
      ...caseSeeds.slice(1),
      [keys.caseDetail(first.case_id), pooled],
    ],
  },
  play: async ({ canvas }) => {
    const shown = within(await pane(canvas, 32));
    await expect(await shown.findByRole("button", { name: "Assign to me" })).toBeVisible();
    await expect(shown.getByText(/^Decide for/)).toHaveTextContent("Decide for Sam Lee");
    await expect(shown.queryByRole("button", { name: /actions/i })).toBeNull();
    await expect(shown.getByRole("link", { name: "Open case" })).toBeVisible();
  },
};

/**
 * The reader asked on the approval themselves and also a delegate on it sees one row, their own,
 * and one row is current (2); a delegator's row shows only where the reader is not asked.
 */
export const OneRowEachRequirement: Story = {
  name: "One row each requirement",
  parameters: { url: choose(first) },
  args: {
    rows: [
      { ...first, id: "0190a000-0000-7000-8000-0000000a0099", on_behalf_of: people.sam.id },
      first,
      assignmentRow(33, { on_behalf_of: people.sam.id }),
    ],
  },
  play: async ({ canvas }) => {
    const [own, theirs, ...rest] = links(canvas);
    await expect(rest).toEqual([]);
    await expect(own).toHaveAttribute("aria-current", "page");
    await expect(own).not.toHaveTextContent("For Sam Lee");
    // The delegator's row sits under their heading (daily walkthrough D-5).
    await expect(within(canvas.getByRole("list", { name: /^For Sam Lee/ })).getByRole("link")).toBe(
      theirs,
    );
    await expect(theirs).not.toHaveAttribute("aria-current");
  },
};

/** j from the page chooses the first row, and again the next, focus on the row. */
export const JMovesTheSelection: Story = {
  name: "j moves the selection",
  play: async ({ canvas, userEvent }) => {
    await userEvent.keyboard("j");
    await waitFor(() => expect(links(canvas)[0]).toHaveAttribute("aria-current", "page"));
    await expect(links(canvas)[0]).toHaveFocus();
    await pane(canvas, 32);
    await userEvent.keyboard("j");
    await waitFor(() => expect(links(canvas)[1]).toHaveAttribute("aria-current", "page"));
    await expect(links(canvas)[1]).toHaveFocus();
    await expect(within(await pane(canvas, 33)).getByText("Sentinel case title 33")).toBeVisible();
  },
};

/** The decisions the Enter story sent, which must stay none. */
let decides = 0;

/**
 * Enter on the row chosen puts focus on the requirement's name, never on an Outcome, so a second
 * Enter decides nothing (the daily walkthrough, D-1); D is the way to the decision.
 */
export const EnterGoesToTheRequirement: Story = {
  name: "Enter goes to the requirement",
  beforeEach: () =>
    mockApi([
      previews,
      [
        /^POST .*\/decide$/,
        () => {
          decides++;
          return json(200, commandResult(paneCase(32, { status: "satisfied" })));
        },
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    decides = 0;
    await userEvent.keyboard("j");
    const shown = within(await pane(canvas, 32));
    await shown.findByText("Sentinel confirm Approve.");
    await userEvent.keyboard("{Enter}");
    const name = shown.getByRole("heading", { level: 2, name: "Approval" });
    await waitFor(() => expect(name).toHaveFocus());
    await userEvent.keyboard("{Enter}");
    await expect(name).toHaveFocus();
    await expect(decides).toBe(0);
  },
};

/** Once the server confirms a decision, the next row is chosen and focused, and both are said. */
export const DecidedAdvances: Story = {
  name: "Decided, advances",
  parameters: { url: choose(first) },
  beforeEach: () =>
    mockApi([
      previews,
      [
        /^POST .*\/decide$/,
        () =>
          json(
            200,
            commandResult(
              paneCase(32, { status: "satisfied", explanation: "Sentinel you approved Case 32." }),
            ),
          ),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    const shown = within(await pane(canvas, 32));
    await shown.findByText("Sentinel confirm Approve.");
    await userEvent.click(shown.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(links(canvas)[1]).toHaveAttribute("aria-current", "page"));
    await waitFor(() => expect(links(canvas)[1]).toHaveFocus());
    const status = canvas.getAllByRole("status")[0] as HTMLElement;
    await expect(status).toHaveTextContent("Sentinel you approved Case 32.");
    await expect(status).toHaveTextContent(/Next: Case 33, .+, Sentinel approval 33/);
    await pane(canvas, 33);
  },
};

/** Rows that lose their first row, as another's decision takes it, after a moment. */
function Losing(props: Parameters<typeof WorkView>[0]) {
  const [shown, setShown] = useState(props.rows);
  useEffect(() => {
    const later = setTimeout(() => setShown(props.rows.slice(1)), 300);
    return () => clearTimeout(later);
  }, [props.rows]);
  return <WorkView {...props} rows={shown} />;
}

/**
 * A row chosen that leaves the list by another's hand stays shown, with a notice and a way to the
 * next, and its row stays where it was, the cursor on it, marked no longer waiting, until the reader
 * moves on, as Linear's inbox holds a row the reader is reading: the list and the pane never
 * disagree, and nothing drifts to another case (exploratory X-S2).
 */
export const SelectedRowGone: Story = {
  name: "Selected row gone",
  parameters: { url: choose(first) },
  render: (args) => <Losing {...args} />,
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText("This is no longer waiting on you.")).toBeVisible();
    await expect(within(await pane(canvas, 32)).getByText("Sentinel case title 32")).toBeVisible();
    await expect(links(canvas)).toHaveLength(3);
    await expect(links(canvas)[0]).toHaveAttribute("aria-current", "page");
    await expect(links(canvas)[0]).toHaveTextContent("No longer waiting on you");
    await userEvent.click(canvas.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(links(canvas)).toHaveLength(2));
    await waitFor(() => expect(links(canvas)[0]).toHaveAttribute("aria-current", "page"));
    await expect(within(await pane(canvas, 33)).getByText("Sentinel case title 33")).toBeVisible();
    await expect(canvas.queryByText("This is no longer waiting on you.")).toBeNull();
  },
};

/** Below 1280 px there is no pane: each row opens its case, as the list does alone. */
export const NarrowNavigates: Story = {
  name: "Narrow, navigates",
  globals: { viewport: { value: "tablet" } },
  play: async ({ canvas }) => {
    await expect(links(canvas)[0]).toHaveAttribute(
      "href",
      `/projects/purchasing/cases/${first.case_id}?requirement=approval`,
    );
    await expect(canvas.getByText("3 waiting on you")).not.toBeVisible();
  },
};

/** While the chosen case is read, the pane shows its outline under the row's title. */
export const PaneLoading: Story = {
  name: "Pane loading",
  parameters: { url: choose(first), queries: [projectsQuery(), ...caseQueries()] },
  beforeEach: () => mockApi([[getCase, never], previews]),
  play: async ({ canvas }) => {
    const shown = within(await pane(canvas, 32));
    await expect(shown.getByText("Sentinel case title 32")).toBeVisible();
    await expect((await pane(canvas, 32)).querySelector('[aria-busy="true"]')).not.toBeNull();
  },
};

/** A case that cannot be read says so in the pane, and the list stays. */
export const PaneError: Story = {
  name: "Pane error",
  parameters: { url: choose(first), queries: [projectsQuery(), ...caseQueries()] },
  beforeEach: () =>
    mockApi([
      [getCase, () => json(403, failure("forbidden", "Sentinel you cannot see this case."))],
    ]),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Case 32 could not be loaded")).toBeVisible();
    await expect(canvas.getByText("Sentinel you cannot see this case.")).toBeVisible();
    await expect(links(canvas)).toHaveLength(3);
  },
};

/** D on the current row puts focus on its decision's primary outcome, as Enter does. */
export const DKeyFocusesTheDecision: Story = {
  name: "D key focuses the decision",
  play: async ({ canvas, userEvent }) => {
    await userEvent.keyboard("j");
    await pane(canvas, 32);
    await userEvent.keyboard("d");
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: /^(Approve|Checking…)$/ })).toHaveFocus(),
    );
    // 3 opens Reject's layer for its reason, and sends nothing.
    await userEvent.keyboard("3");
    const layer = await screen.findByRole("dialog", { name: "Reject" });
    await waitFor(() => expect(layer).toBeVisible());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.getByRole("button", { name: "Reject" })).toHaveFocus());
  },
};

const [quote] = storyCase().evidence as [EvidenceItem];

/**
 * From 1280 px a file in the pane opens in the list's column beside it, the list kept behind it,
 * the case and its decision still in the pane (NV-3); Escape goes back to the list, with focus on
 * the file's name.
 */
export const EvidenceInThePane: Story = {
  name: "Evidence in the pane",
  parameters: { url: choose(first) },
  beforeEach: () =>
    mockApi([
      previews,
      [/GET .*\/renditions\/text/, () => textRendition("Sentinel text of the file.")],
      [/GET .*\/document-versions\//, () => documentVersion(quote, "/storage/quote")],
      [/GET \/storage\//, () => quotePdf()],
    ]),
  play: async ({ canvas, userEvent }) => {
    const shown = within(await pane(canvas, 32));
    const row = links(canvas)[0] as HTMLElement;
    const file = await shown.findByRole("link", { name: "Laptop quote" });
    await expect(file.getAttribute("href")).toMatch(/^\/\?case=.*&file=/);
    await userEvent.click(file);
    const viewer = await screen.findByRole("region", { name: "Laptop quote" });
    await expect(within(viewer).getByRole("heading", { name: "Laptop quote" })).toHaveFocus();
    // The document takes the list's place, left of the pane, whose decision stays in view.
    await waitFor(() => expect(row).not.toBeVisible());
    const approve = shown.getByRole("button", { name: "Approve" });
    await expect(approve).toBeVisible();
    await expect(viewer.getBoundingClientRect().right).toBeLessThanOrEqual(
      approve.getBoundingClientRect().left,
    );
    await waitFor(() =>
      expect(approve.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight),
    );
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Laptop quote" })).toBeNull());
    await waitFor(() => expect(shown.getByRole("link", { name: "Laptop quote" })).toHaveFocus());
    // The list is back, its row still chosen.
    await expect(links(canvas)[0]).toBeVisible();
    await expect(links(canvas)[0]).toHaveAttribute("aria-current", "page");
  },
};

/** The case of row 32 while its budget review waits on Rowan Reviewer beside the approval. */
const alongside = (() => {
  const detail = paneCase(32);
  return {
    ...detail,
    evaluation: {
      ...detail.evaluation,
      requirements: detail.evaluation.requirements.map((r) =>
        r.id === "budget" ? { ...r, status: "open" as const, waitingOn: [people.rowan.id] } : r,
      ),
    },
  };
})();

/**
 * Whom the case waits on, as the engine says it, while it waits on someone else too, and its two
 * newest comments stand above the decision, and how many more there are leads to
 * History on the case's page.
 */
export const LatestComments: Story = {
  name: "Latest comments",
  parameters: {
    url: choose(first),
    queries: [
      projectsQuery(),
      ...caseQueries(),
      ...caseSeeds.slice(1),
      [keys.caseDetail(first.case_id), alongside],
      [
        commentList({ case_id: first.case_id }).queryKey,
        {
          items: [1, 2, 3, 4].map((n) => comment(n, { case_id: first.case_id })),
          next_cursor: null,
        },
      ],
    ],
  },
  play: async ({ canvas }) => {
    const shown = within(await pane(canvas, 32));
    await expect(await shown.findByText("Sentinel waiting on you for Approval 32.")).toBeVisible();
    const latest = within(await shown.findByRole("region", { name: "Latest comments" }));
    await expect(await latest.findByText("Sentinel comment 4.")).toBeVisible();
    await expect(latest.getByText("Sentinel comment 3.")).toBeVisible();
    await expect(latest.queryByText("Sentinel comment 2.")).toBeNull();
    await expect(latest.getByRole("link", { name: "2 more in History" })).toHaveAttribute(
      "href",
      `/projects/purchasing/cases/${first.case_id}?tab=history`,
    );
    // Above the decision.
    const approve = shown.getByRole("button", { name: "Approve" });
    await expect(
      latest.getByText("Sentinel comment 4.").compareDocumentPosition(approve) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  },
};

/**
 * The server answers no row for the filters the address names: the list says so and offers to
 * clear them, rather than saying nothing waits.
 */
export const FilteredToNothing: Story = {
  name: "Filtered to nothing",
  args: { rows: [], total: 0 },
  parameters: { url: "/?due=overdue&process=0190a000-0000-7000-8000-0000000000bb" },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No work matches these filters.")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Clear filters" })).toBeVisible();
    await expect(canvas.queryByText("Nothing is waiting on you")).toBeNull();
  },
};
