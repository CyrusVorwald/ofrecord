import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent as user, waitFor, within } from "storybook/test";
import { ApiError } from "@/lib/api";
import { history } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import {
  CASE_ID,
  caseQueries,
  decision,
  historyEntry,
  mockApi,
  PROJECT_ID,
  people,
  previews,
  requirement,
  requirementOf,
  storyCase,
} from "@/testing/stories";
import { CaseError, CaseNotFound, CasePageSkeleton } from "./case-page-states";
import { CaseView } from "./case-view";

const historyKey = history.infiniteListOptions({
  project_id: PROJECT_ID,
  case_id: CASE_ID,
  limit: 25,
}).queryKey;

const meta = {
  title: "Case/Case page",
  component: CaseView,
  parameters: {
    layout: "fullscreen",
    queries: [
      ...caseQueries(),
      [historyKey, { pages: [{ items: [historyEntry()], next_cursor: null }], pageParams: [null] }],
    ],
  },
  args: { detail: storyCase() },
  beforeEach: () => mockApi([previews]),
  decorators: [
    (Story) => (
      <main className="flex min-h-svh flex-col">
        <Story />
      </main>
    ),
  ],
} satisfies Meta<typeof CaseView>;
export default meta;
type Story = StoryObj<typeof meta>;

const wide = { viewport: { value: "wide" } };
const phone = { viewport: { value: "phone" } };

/** The reader's turn leads, as a way to it; the record sits beside the list. */
export const WaitingOnYou: Story = {
  name: "Waiting on you",
  globals: wide,
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("heading", { level: 1, name: "Laptops for the design team" }),
    ).toBeVisible();
    await expect(
      canvas.getByRole("link", { name: "Sentinel waiting on you for Budget review." }),
    ).toHaveAttribute("href", "/?requirement=budget");
    for (const sentence of [
      "Sentinel blocker one.",
      "Sentinel blocker two.",
      "Sentinel Review stage explanation.",
      "Sentinel Decision stage explanation.",
      "Sentinel Budget review explanation.",
      "Sentinel Approval explanation.",
    ]) {
      await expect(canvas.getByText(sentence, { exact: true })).toBeVisible();
    }
    await expect(canvas.getByRole("heading", { name: "Where it stands" })).toBeVisible();
    await expect(canvas.getAllByText("Waiting on you", { exact: true })).toHaveLength(1);
    await expect(canvas.getByTitle("Sentinel Approved milestone explanation.")).toBeVisible();
  },
};

/** Nothing waits on the reader: the headline is a sentence, and no row carries the accent. */
export const WaitingOnSomeoneElse: Story = {
  name: "Waiting on someone else",
  args: {
    detail: storyCase({
      evaluation: {
        headline: "Sentinel waiting on Sam Lee for Budget review.",
        blockers: ["Sentinel Approved waits for Budget review."],
        waitingOnYou: [],
        actions: [],
      },
    }),
  },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("Sentinel waiting on Sam Lee for Budget review.", { selector: "p" }),
    ).toBeVisible();
    await expect(canvas.queryByText("Waiting on you", { exact: true })).toBeNull();
    // One blocker says no more than the headline.
    await expect(canvas.queryByRole("heading", { name: "Where it stands" })).toBeNull();
  },
};

/** A requirement open beside the list on a 13 inch laptop, its decision within reach. */
export const RequirementOpen: Story = {
  name: "Requirement open",
  parameters: { url: "/?requirement=budget" },
  globals: wide,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("link", { name: /^Budget review/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(canvas.getByRole("heading", { level: 2, name: "Budget review" })).toBeVisible();
    for (const sentence of [
      "Sentinel why you may act on Budget review.",
      "Sentinel why Budget review applies.",
      "Sentinel Budget review was due yesterday.",
      "Sentinel file 1.",
      "Sentinel file 2.",
    ]) {
      await expect(canvas.getByText(sentence, { exact: true })).toBeVisible();
    }
    await expect(await canvas.findByText("Sentinel confirm Approve.")).toBeVisible();
    const approve = canvas.getByRole("button", { name: "Approve" });
    await expect(approve.getBoundingClientRect().bottom).toBeLessThan(800);
    // Sam Lee is asked beside the reader; who may decide folds away.
    await expect(canvas.getByText("Sam Lee")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Who may decide" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  },
};

/** At 390 px the requirement is a view of its own, in the emailed page's order. */
export const RequirementOpenOnAPhone: Story = {
  name: "Requirement open on a phone",
  parameters: { url: "/?requirement=budget" },
  globals: phone,
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("tab", { name: "Requirements" })).toBeNull();
    await expect(canvas.queryByText("Sentinel blocker one.")).toBeNull();
    const order = [
      canvas.getByRole("heading", { level: 2, name: "Budget review" }),
      canvas.getByText("Sentinel Budget review explanation.", { exact: true }),
      canvas.getByText("Sentinel why you may act on Budget review."),
      canvas.getByText("30,000.00 USD"),
      canvas.getByText("Laptop quote"),
      canvas.getByRole("button", { name: "Approve" }),
    ];
    for (const [index, element] of order.slice(1).entries()) {
      await expect(
        (order[index] as HTMLElement).compareDocumentPosition(element) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  },
};

/** Enter opens a requirement and moves to its name; Escape closes it and returns to its row. */
export const Keyboard: Story = {
  globals: wide,
  play: async ({ canvas, userEvent }) => {
    const row = canvas.getByRole("link", { name: /^Budget review/ });
    row.focus();
    await userEvent.keyboard("{Enter}");
    const heading = await canvas.findByRole("heading", { level: 2, name: "Budget review" });
    await waitFor(() => expect(heading).toHaveFocus());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.getByRole("link", { name: /^Budget review/ })).toHaveFocus());
  },
};

export const LinkToARequirementThatIsNotOnTheCase: Story = {
  name: "Link to a requirement that is not on the case",
  parameters: { url: "/?requirement=nothing" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { level: 2, name: "Details" })).toBeVisible();
  },
};

const ended = (state: "approved" | "rejected" | "closed", sentence: string) =>
  storyCase({
    case: {
      ...storyCase().case,
      final_state: state,
      ended_at: "2026-09-27T10:00:00.000Z",
    },
    evaluation: {
      ended: { state, at: "2026-09-27T10:00:00.000Z" },
      headline: null,
      blockers: [sentence],
      waitingOnYou: [],
      actions: [],
    },
  });

/** How it ended, said once, with the state beside the title. */
export const EndedAsApproved: Story = {
  name: "Ended as approved",
  args: { detail: ended("approved", "Sentinel this case ended as approved.") },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByText("Sentinel this case ended as approved.")).toHaveLength(1);
    await expect(canvas.getAllByText("Approved", { selector: "[data-slot=badge]" })).toHaveLength(
      2,
    );
    await expect(canvas.queryByRole("heading", { name: "Where it stands" })).toBeNull();
  },
};

export const EndedAsRejected: Story = {
  name: "Ended as rejected",
  args: { detail: ended("rejected", "Sentinel this case ended as rejected.") },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sentinel this case ended as rejected.")).toBeVisible();
  },
};

export const EndedAsClosed: Story = {
  name: "Ended as closed",
  args: {
    detail: ended("closed", "Sentinel this case ended as closed."),
  },
  parameters: { url: "/?requirement=budget" },
  globals: wide,
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sentinel this case ended as closed.")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Approve" })).toBeNull();
  },
};

/** The requester, after a return: what was asked, by whom, and why, and the submission to make. */
export const ReturnedToTheRequester: Story = {
  name: "Returned to the requester",
  parameters: { queries: caseQueries(people.riley), url: "/?requirement=documents" },
  args: {
    detail: storyCase({
      evaluation: {
        headline: "Sentinel waiting on you for Quote and justification.",
        waitingOnYou: ["documents"],
        requirements: [
          requirement({
            id: "documents",
            name: "Quote and justification",
            kind: "submission",
            explanation: "Sentinel Ada Approver returned it: the quote has expired.",
            whyYouMayAct: "Sentinel you started this case.",
            waitingOn: [people.riley.id],
            evidence: {
              needs: [],
              missing: ["Sentinel a quote dated this month."],
              stale: [],
              superseded: [],
            },
            outcomes: [{ name: "Submit", effect: "satisfies", rationaleRequired: false }],
            reasonHelp: "Sentinel optional.",
          }),
        ],
        actions: [{ command: "decide", requirementId: "documents", outcomes: ["Submit"] }],
      },
    }),
  },
  globals: wide,
  play: async ({ canvas }) => {
    const panel = within(canvas.getByRole("region", { name: "Quote and justification" }));
    for (const sentence of [
      "Sentinel Ada Approver returned it: the quote has expired.",
      "Sentinel you started this case.",
      "Sentinel a quote dated this month.",
      "Sentinel optional.",
    ]) {
      await expect(panel.getByText(sentence, { exact: true })).toBeVisible();
    }
    await expect(panel.getByRole("button", { name: "Submit" })).toBeVisible();
  },
};

/** A decision to reconfirm against what changed: amber, with its one press. */
export const NeedsReconfirmation: Story = {
  name: "Needs reconfirmation",
  parameters: { url: "/?requirement=budget" },
  args: {
    detail: (() => {
      const base = storyCase();
      return storyCase({
        decisions: [decision()],
        evaluation: {
          requirements: base.evaluation.requirements.map((r) =>
            r.id === "budget"
              ? {
                  ...r,
                  status: "needs_reconfirmation" as const,
                  overdue: false,
                  dueSentence: null,
                  needsReconfirmation: [
                    {
                      decision: {
                        id: "0190a000-0000-7000-8000-000000000d01",
                        actorId: people.ada.id,
                        deciderId: people.ada.id,
                        outcome: "Approve",
                        at: "2026-09-26T14:05:00.000Z",
                      },
                      trigger: "Sentinel the quote changed after this decision.",
                    },
                  ],
                }
              : r,
          ),
          actions: [
            {
              command: "reconfirm",
              requirementId: "budget",
              decisionId: "0190a000-0000-7000-8000-000000000d01",
            },
          ],
        },
      });
    })(),
  },
  globals: wide,
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sentinel the quote changed after this decision.")).toBeVisible();
    await expect(await canvas.findByText("Sentinel confirm reconfirm.")).toBeVisible();
    await expect(
      canvas.getByText("Sentinel procurement policy, section 4.2, version 3."),
    ).toBeVisible();
    await expect(canvas.getAllByText("Needs reconfirmation")[0]).toBeVisible();
  },
};

/** A decision refused because the case moved: what changed, and a way to decide again. */
export const Conflict: Story = {
  parameters: { url: "/?requirement=budget" },
  globals: wide,
  beforeEach: () =>
    mockApi([
      previews,
      [
        /POST .*\/decide$/,
        () =>
          json(
            409,
            failure("conflict", "Sentinel the case changed since you last saw it.", {
              current: storyCase(),
              changes: ["Sentinel Sam Lee chose Approve on Legal review."],
            }),
          ),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    const reason = canvas.getByRole("textbox", { name: "Reason" });
    await userEvent.type(reason, "Within budget.");
    await userEvent.click(canvas.getByRole("button", { name: "Approve" }));
    const notice = await canvas.findByText("Sentinel the case changed since you last saw it.");
    await expect(canvas.getByText("Sentinel Sam Lee chose Approve on Legal review.")).toBeVisible();
    await expect(canvas.getByText("Check the case and decide again.")).toBeVisible();
    await expect(notice.closest("[role=status]")).not.toBeNull();
    await expect(canvas.queryByText(/Reference/)).toBeNull();
    await expect(reason).toHaveValue("Within budget.");
  },
};

/** The reader may not decide: the engine's reason stands where the decision would. */
export const ReaderBarred: Story = {
  name: "The reader may not decide",
  parameters: { url: "/?requirement=budget" },
  args: {
    detail: storyCase({
      evaluation: {
        waitingOnYou: [],
        headline: "Sentinel waiting on Sam Lee for Budget review.",
        requirements: [
          requirementOf(storyCase(), "budget", {
            waitingOn: [people.sam.id],
            eligible: [people.sam.id],
            barred: [{ actorId: people.ada.id, reason: "Sentinel you started this case." }],
          }),
        ],
        actions: [],
      },
    }),
  },
  globals: wide,
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sentinel you started this case.")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Approve" })).toBeNull();
  },
};

const longValue =
  "A value long enough to wrap across several lines of the heading without pushing anything off the side of the page";

/** Ten facts, long values: four in the heading, the rest in the record's details. */
export const TenFactsWithLongValues: Story = {
  name: "Ten facts with long values",
  globals: wide,
  args: {
    detail: storyCase({
      facts: Array.from({ length: 10 }, (_, n) => ({
        slug: `fact-${n}`,
        label: `Fact ${n + 1}`,
        text: `${longValue} ${n + 1}.`,
      })),
    }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(`${longValue} 1.`)).toBeVisible();
    await expect(canvas.getByText(`${longValue} 10.`)).toBeVisible();
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(1280);
  },
};

/** A title as long as a record's name gets, and a fact equal to it left out. */
export const LongTitle: Story = {
  name: "Long title",
  globals: phone,
  args: {
    detail: storyCase({
      title:
        "Replacement laptops, docking stations, and monitors for the design and research teams",
      facts: [
        {
          slug: "name",
          label: "Name",
          text: "Replacement laptops, docking stations, and monitors for the design and research teams",
        },
        { slug: "amount", label: "Amount", text: "30,000.00 USD" },
      ],
    }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.queryByText("Name")).toBeNull();
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  },
};

export const EvidenceTab: Story = {
  name: "Evidence",
  parameters: { url: "/?tab=evidence" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("tab", { name: /Evidence/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(canvas.getByText("Why we need laptops")).toBeVisible();
  },
};

export const HistoryTab: Story = {
  name: "History",
  parameters: { url: "/?tab=history" },
  play: async ({ canvas }) => {
    const panel = within(canvas.getByRole("tabpanel"));
    await expect(
      await panel.findByText("Sentinel Rowan Reviewer chose Approve on Budget review."),
    ).toBeVisible();
    await user.click(panel.getByRole("button", { name: "Identifiers" }));
  },
};

export const Loading: StoryObj = {
  render: () => <CasePageSkeleton />,
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("[aria-busy=true]")).not.toBeNull();
  },
};

export const NotFound: StoryObj = {
  name: "Not found",
  render: () => <CaseNotFound />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { level: 1, name: "Case not found" })).toBeVisible();
  },
};

export const CouldNotLoad: StoryObj = {
  name: "Could not load",
  render: () => (
    <CaseError
      error={
        new ApiError(500, {
          error: {
            code: "internal",
            message: "Sentinel something went wrong on the server.",
            request_id: "0190a8f2-5c1e-7a3b-9d4e-2f6a8b0c1d3e",
          },
        })
      }
    />
  ),
  play: async ({ canvas }) => {
    const alert = canvas.getByRole("alert");
    await expect(alert).toHaveTextContent("Sentinel something went wrong on the server.");
    await expect(alert).toHaveTextContent("Reference 0190a8f2-5c1e-7a3b-9d4e-2f6a8b0c1d3e");
  },
};
