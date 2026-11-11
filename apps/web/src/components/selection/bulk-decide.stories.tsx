import type { CaseDetail } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";
import type { BulkRow } from "@/lib/bulk-decide";
import { commandResult, failure, json } from "@/testing/fixtures";
import {
  caseQueries,
  mockApi,
  PROJECT_ID,
  people,
  posted,
  preview,
  requirement,
  storyCase,
} from "@/testing/stories";
import { BulkDecide } from "./bulk-decide";

// Deciding on many cases at once (docs/client/lists.md, Selection and bulk actions).

const caseIdOf = (n: number) => `0190a000-0000-7000-8000-0000000c0${String(n).padStart(3, "0")}`;
const approveReturnReject = [
  { name: "Approve", effect: "satisfies" as const, rationaleRequired: false },
  { name: "Return", effect: "returns" as const, rationaleRequired: true },
  { name: "Reject", effect: "rejects" as const, rationaleRequired: true },
];

/** Case `n`, its approval waiting on the reader with `outcomes`, at version 7. */
function caseNumbered(n: number, outcomes = approveReturnReject): CaseDetail {
  const base = storyCase();
  return storyCase({
    case: { ...base.case, id: caseIdOf(n), number: n },
    title: `Sentinel case title ${n}`,
    facts: [{ slug: "amount", label: "Amount", text: `${n},000.00 USD` }],
    evaluation: {
      requirements: [requirement({ id: "approval", name: "Approval", kind: "approval", outcomes })],
      waitingOnYou: ["approval"],
      actions: [
        {
          command: "decide",
          requirementId: "approval",
          outcomes: outcomes.map((o) => o.name),
        },
      ],
    },
  });
}

const rowOf = (n: number, fields: Partial<BulkRow> = {}): BulkRow => ({
  id: `row-${n}`,
  projectId: PROJECT_ID,
  caseId: caseIdOf(n),
  caseNumber: n,
  title: `Sentinel case title ${n}`,
  requirementId: "approval",
  requirementName: "Approval",
  onBehalfOf: null,
  fact: { label: "Amount", text: `${n},000.00 USD` },
  ...fields,
});

const numberIn = (url: string) =>
  Number(/cases\/0190a000-0000-7000-8000-0000000c0(\d+)/.exec(url)?.[1]);

/**
 * The API for the panel: each case as `cases` has it, each dry run confirming its own case, Case
 * 32's with a warning, and each decision answered by `answer`, recorded in `posted`.
 */
const panelApi =
  (
    cases: Record<number, CaseDetail>,
    answer: (n: number) => Response | Promise<Response> = (n) =>
      json(200, commandResult(cases[n] as CaseDetail)),
  ) =>
  () => {
    posted.length = 0;
    mockApi([
      [
        /\?dry_run=true$/,
        (request, body) => {
          const n = numberIn(request.url);
          return json(
            200,
            preview(
              `Sentinel confirm ${String(body.outcome)} on Case ${n}.`,
              [`Sentinel Case ${n} moves to its next stage.`],
              n === 32 ? ["Sentinel nobody is asked to provide the order number."] : [],
            ),
          );
        },
      ],
      [
        /^POST .*\/decide$/,
        (request, body) => {
          posted.push(body);
          return answer(numberIn(request.url));
        },
      ],
      [/^GET .*\/cases\/[^/?]+$/, (request) => json(200, cases[numberIn(request.url)])],
    ]);
  };

const three = { 31: caseNumbered(31), 32: caseNumbered(32), 33: caseNumbered(33) };

/** The run of case `n`'s `i`th Check that found a concern. */
const concernRun = (n: number, i: number) =>
  `0190a000-0000-7000-8000-0000000d${String(n).padStart(2, "0")}${i}0`;

/** Case `n` with `found` Checks that found a concern on its approval. */
function withConcerns(n: number, found: number): CaseDetail {
  const base = caseNumbered(n);
  const concern = (i: number) => ({
    check_run_id: concernRun(n, i),
    check_id: `sentinel-check-${i}`,
    check_name: `Sentinel check ${i}`,
    result: "concern" as const,
    requester_sentence: null,
    reviewer_sentences: [`Sentinel check ${i} found a concern.`],
    track_record: null,
    taken: null,
  });
  return {
    ...base,
    requirement_checks: { approval: Array.from({ length: found }, (_, i) => concern(i + 1)) },
  };
}

const meta = {
  title: "Selection/Bulk decide",
  component: BulkDecide,
  parameters: { queries: caseQueries() },
  args: {
    rows: [31, 32, 33].map((n) => rowOf(n)),
    open: true,
    onOpenChange: fn(),
    onClosed: fn(),
  },
  beforeEach: panelApi(three),
} satisfies Meta<typeof BulkDecide>;
export default meta;
type Story = StoryObj<typeof meta>;

const panel = () => within(screen.getByRole("dialog"));

/** Presses Approve on the three once each confirmation is asked for, slow under load: the panel. */
async function approveAll(userEvent: { click: (element: Element) => Promise<void> }) {
  const dialog = panel();
  const approve = await dialog.findByRole(
    "button",
    { name: "Approve 3 cases" },
    { timeout: 10_000 },
  );
  await waitFor(() => expect(approve).not.toHaveAttribute("aria-disabled", "true"), {
    timeout: 10_000,
  });
  await userEvent.click(approve);
  return dialog;
}

/**
 * Every case shows its title, its amount, and the server's confirmation of its own decision, with
 * what it changes and any warning; Approve waits until all three are shown.
 */
export const BulkDecidePreviews: Story = {
  name: "Bulk decide previews",
  play: async () => {
    await expect(await screen.findByText("Sentinel confirm Approve on Case 33.")).toBeVisible();
    const dialog = panel();
    for (const n of [31, 32, 33]) {
      await expect(await dialog.findByText(`Sentinel confirm Approve on Case ${n}.`)).toBeVisible();
      await expect(dialog.getByText(`${n},000.00 USD`)).toBeVisible();
      await expect(dialog.getByText(`Sentinel Case ${n} moves to its next stage.`)).toBeVisible();
    }
    await expect(
      dialog.getByText("Sentinel nobody is asked to provide the order number."),
    ).toBeVisible();
    await waitFor(() =>
      expect(dialog.getByRole("button", { name: "Approve 3 cases" })).not.toHaveAttribute(
        "aria-disabled",
        "true",
      ),
    );
    await expect(dialog.getByRole("radio", { name: "Approve" })).toBeChecked();
    // A Return needs its reason before its confirmations are asked for.
    await expect(posted).toHaveLength(0);
  },
};

/**
 * The panel once it is open and settled past its opening fade, found by its own title, never a
 * closing one another story left.
 */
const settledPanel = async (title: string) => {
  const box = await screen.findByRole("dialog", { name: title });
  await waitFor(() => expect(box).toBeVisible());
  return within(box);
};

/**
 * Cases a Check found a concern on are listed apart, each with how many, and are not approved
 * with the others until the reader includes one (Ramp's "ready to approve" and "needs review").
 * Their cases are their own numbers, so no story's read of a case is another's.
 */
export const BulkDecideConcernsApart: Story = {
  name: "Bulk decide keeps cases with concerns apart",
  args: { rows: [41, 42, 43].map((n) => rowOf(n)) },
  beforeEach: panelApi({ 41: caseNumbered(41), 42: withConcerns(42, 3), 43: caseNumbered(43) }),
  play: async ({ userEvent }) => {
    const dialog = await settledPanel("Decide on 3 cases");
    const flagged = within(await dialog.findByRole("region", { name: "1 case with concerns" }));
    await waitFor(() => expect(flagged.getByText("Sentinel case title 42")).toBeVisible());
    await expect(flagged.getByText("3 concerns")).toBeVisible();
    const approve = await dialog.findByRole("button", { name: "Approve 2 cases" });
    await waitFor(() => expect(approve).not.toHaveAttribute("aria-disabled", "true"));
    await expect(dialog.queryByText("Sentinel confirm Approve on Case 42.")).toBeNull();
    await userEvent.click(approve);
    await waitFor(() => expect(posted).toHaveLength(2));
    // Each decision names the concerns it was judged beside: none on the cases sent.
    await expect(posted.map((body) => body.concerns_seen)).toEqual([[], []]);
    await waitFor(() => expect(dialog.getAllByText("Done", { selector: "p" })).toHaveLength(2));
  },
};

/** Including a case with concerns puts it in the batch, its own decision confirmed with the rest. */
export const BulkDecideConcernsIncluded: Story = {
  name: "Bulk decide includes a case with concerns once ticked",
  args: { rows: [44, 45, 46].map((n) => rowOf(n)) },
  beforeEach: panelApi({ 44: caseNumbered(44), 45: withConcerns(45, 1), 46: caseNumbered(46) }),
  play: async ({ userEvent }) => {
    const dialog = await settledPanel("Decide on 3 cases");
    await waitFor(() => expect(dialog.getByText("1 concern")).toBeVisible());
    await userEvent.click(await dialog.findByRole("checkbox", { name: "Include Case 45" }));
    await waitFor(() =>
      expect(dialog.getByText("Sentinel confirm Approve on Case 45.")).toBeVisible(),
    );
    const approve = dialog.getByRole("button", { name: "Approve 3 cases" });
    await waitFor(() => expect(approve).not.toHaveAttribute("aria-disabled", "true"));
    await userEvent.click(approve);
    await waitFor(() => expect(posted).toHaveLength(3));
    // The case included names the concern it was decided beside, so a new one refuses it.
    await expect(posted.map((body) => body.concerns_seen)).toContainEqual([concernRun(45, 1)]);
  },
};

/**
 * A case whose concerns changed since it was judged, or whose checks still run, is refused by the
 * server, on its own line, and needs a look; the others are decided (clarity review, minor 7).
 */
export const BulkDecideConcernsChanged: Story = {
  name: "Bulk decide refuses a case whose concerns changed",
  args: { rows: [48, 49].map((n) => rowOf(n)) },
  beforeEach: panelApi({ 48: withConcerns(48, 1), 49: caseNumbered(49) }, (n) =>
    n === 48
      ? json(
          422,
          failure("refused", "Sentinel a check found a concern you have not seen.", {
            refusal: {
              code: "concerns-unseen",
              message: "Sentinel a check found a concern you have not seen.",
            },
          }),
        )
      : json(200, commandResult(caseNumbered(49))),
  ),
  play: async ({ args, userEvent }) => {
    const dialog = await settledPanel("Decide on 2 cases");
    await userEvent.click(await dialog.findByRole("checkbox", { name: "Include Case 48" }));
    // Its confirmations are asked for afresh once Case 48 is included: slow under a loaded run.
    const approve = await dialog.findByRole(
      "button",
      { name: "Approve 2 cases" },
      { timeout: 10_000 },
    );
    await waitFor(() => expect(approve).not.toHaveAttribute("aria-disabled", "true"), {
      timeout: 10_000,
    });
    await userEvent.click(approve);
    const line = await dialog.findByText("Sentinel a check found a concern you have not seen.");
    await expect(line.closest("li")).toHaveTextContent("Case 48");
    await waitFor(() => expect(dialog.getAllByText("Done", { selector: "p" })).toHaveLength(1));
    await userEvent.click(dialog.getByRole("button", { name: "Done" }));
    await expect(args.onClosed).toHaveBeenCalledWith(["row-48"]);
  },
};

/** With every case flagged and none included, nothing can be sent, and the line says why. */
export const BulkDecideOnlyConcerns: Story = {
  name: "Bulk decide with only cases with concerns",
  args: { rows: [rowOf(47)] },
  beforeEach: panelApi({ 47: withConcerns(47, 2) }),
  play: async () => {
    const dialog = await settledPanel("Decide on 1 case");
    await waitFor(() =>
      expect(dialog.getByText("Include a case with concerns to decide on it.")).toBeVisible(),
    );
    await expect(dialog.getByRole("button", { name: "Approve 0 cases" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  },
};

/**
 * Approve sends one decision per case, each with its own version; two are done, and one the
 * server refused for a change underneath says what changed and needs a look.
 */
export const BulkDecideMixedResults: Story = {
  name: "Bulk decide mixed results",
  beforeEach: panelApi(three, (n) =>
    n === 32
      ? json(
          409,
          failure("conflict", "Sentinel the case changed since you last saw it.", {
            changes: ["Sentinel Sam Lee chose Return on Approval."],
          }),
        )
      : json(200, commandResult(three[n as 31 | 33])),
  ),
  play: async ({ args, userEvent }) => {
    const dialog = await approveAll(userEvent);
    // The refused case is read again, so its line may draw anew once more: each read is waited on.
    await waitFor(() =>
      expect(dialog.getByText("Sentinel the case changed since you last saw it.")).toBeVisible(),
    );
    await waitFor(() =>
      expect(dialog.getByText("Sentinel Sam Lee chose Return on Approval.")).toBeVisible(),
    );
    await waitFor(() => expect(dialog.getAllByText("Done", { selector: "p" })).toHaveLength(2));
    await expect(await dialog.findByText("Chose Approve on 2. 1 needs a look.")).toBeVisible();
    await expect(posted.map((body) => body.expected_version)).toEqual([7, 7, 7]);
    await expect(posted.every((body) => body.outcome === "Approve")).toBe(true);
    await userEvent.click(dialog.getByRole("button", { name: "Done" }));
    await expect(args.onClosed).toHaveBeenCalledWith(["row-32"]);
  },
};

/**
 * Cases that share no outcome cannot be decided on together: the panel says so and confirms
 * nothing; a delegator's row is left out with why.
 */
export const BulkDecideDisabledWithReason: Story = {
  name: "Bulk decide disabled with reason",
  args: {
    rows: [rowOf(31), rowOf(34), rowOf(35, { onBehalfOf: people.sam.id })],
  },
  beforeEach: panelApi({
    31: caseNumbered(31),
    34: caseNumbered(34, [{ name: "Accept", effect: "satisfies", rationaleRequired: false }]),
  }),
  play: async () => {
    const dialog = panel();
    await waitFor(() =>
      expect(
        dialog.getByText(
          "These cases share no outcome to decide on together. Decide on them one at a time.",
        ),
      ).toBeVisible(),
    );
    await expect(
      dialog.getByText("Case 35 is for Sam Lee. Decide for them one case at a time."),
    ).toBeVisible();
    await expect(dialog.queryByRole("radio")).toBeNull();
    await expect(dialog.getByRole("button", { name: /^Decide/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  },
};

/** A Return needs one reason for every case before its confirmations are asked for. */
export const ReturnNeedsAReason: Story = {
  name: "Return needs a reason",
  play: async ({ userEvent }) => {
    const dialog = panel();
    await userEvent.click(await dialog.findByRole("radio", { name: "Return" }));
    await waitFor(() => expect(dialog.getByText("Enter a reason to Return.")).toBeVisible());
    await expect(dialog.getByRole("button", { name: /^Return/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await userEvent.type(dialog.getByLabelText("Reason"), "Sentinel the quote has expired.");
    await expect(
      await dialog.findByText("Sentinel confirm Return on Case 31.", {}, { timeout: 3000 }),
    ).toBeVisible();
    await waitFor(() =>
      expect(dialog.getByRole("button", { name: "Return 3 cases" })).not.toHaveAttribute(
        "aria-disabled",
        "true",
      ),
    );
  },
};

/**
 * The reason typed outlasts Escape (review S2): the panel opens again with it, and Cancel discards
 * it, so the next open starts empty.
 */
export const ReasonSurvivesEscape: Story = {
  name: "Reason survives Escape",
  render: (args) => {
    const [open, setOpen] = useState(true);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Decide again
        </button>
        <BulkDecide {...args} rows={open ? args.rows : []} open={open} onOpenChange={setOpen} />
      </>
    );
  },
  play: async ({ canvas, userEvent }) => {
    const reason = await panel().findByLabelText("Reason");
    await userEvent.type(reason, "Sentinel the quote has expired.");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.click(canvas.getByRole("button", { name: "Decide again" }));
    await waitFor(() =>
      expect(panel().getByLabelText("Reason")).toHaveValue("Sentinel the quote has expired."),
    );
    await userEvent.click(panel().getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.click(canvas.getByRole("button", { name: "Decide again" }));
    await waitFor(() => expect(panel().getByLabelText("Reason")).toHaveValue(""));
  },
};

/** Lets the first decision `heldFirst` held answer. */
let answerFirst = () => {};
/** Each decision answered as its case reads, the first held until `answerFirst`. */
const heldFirst = (cases: Record<number, CaseDetail>) => {
  let calls = 0;
  const gate = new Promise<void>((resolve) => {
    answerFirst = resolve;
  });
  return async (n: number) => {
    if (calls++ === 0) await gate;
    return json(200, commandResult(cases[n] as CaseDetail));
  };
};
const fiftyOneAndTwo = { 51: caseNumbered(51), 52: caseNumbered(52) };

/**
 * While its decisions are out the panel says Sending, and Escape and a press outside leave it
 * open, as every layer waits for its answer (form-dialog.tsx); once they have answered, Escape
 * closes it.
 */
export const EscapeWhileSending: Story = {
  name: "Escape while sending",
  args: { rows: [51, 52].map((n) => rowOf(n)) },
  beforeEach: () => panelApi(fiftyOneAndTwo, heldFirst(fiftyOneAndTwo))(),
  play: async ({ args }) => {
    const dialog = await settledPanel("Decide on 2 cases");
    // Both confirmations are asked for first: slow under a loaded run.
    const ready = () => dialog.getByRole("button", { name: "Approve 2 cases" });
    await waitFor(() => expect(ready().getAttribute("aria-disabled")).not.toBe("true"), {
      timeout: 10_000,
    });
    await userEvent.click(ready());
    await waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));
    await expect(await dialog.findByRole("button", { name: "Sending" })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    // A press outside the panel, on the page under it.
    await userEvent.setup({ pointerEventsCheck: 0 }).click(document.body);
    await expect(screen.getByRole("dialog", { name: "Decide on 2 cases" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Sending" })).toBeInTheDocument();
    await expect(args.onOpenChange).not.toHaveBeenCalled();
    answerFirst();
    await waitFor(() => expect(dialog.getAllByText("Done", { selector: "p" })).toHaveLength(2));
    // Escape pressed as the answers are drawn closes it: the panel's refusal follows its sending.
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(args.onOpenChange).toHaveBeenCalledWith(false));
  },
};

/** The mixed results' panel, sent: two decided, Case 32's refused on a conflict. */
const mixedApi = panelApi(three, (n) =>
  n === 32
    ? json(409, failure("conflict", "Sentinel the case changed since you last saw it."))
    : json(200, commandResult(three[n as 31 | 33])),
);
/** Sends Approve on the three and waits for the results: its Done. */
async function decideAll(userEvent: { click: (element: Element) => Promise<void> }) {
  const dialog = await approveAll(userEvent);
  return dialog.findByRole("button", { name: "Done" }, { timeout: 10_000 });
}

/**
 * Once sent, focus is on Done, the panel's one act, which says the result as its description
 * (KB-4; quality web-10, K-6).
 */
export const AfterDecidingFocusIsOnDone: Story = {
  beforeEach: mixedApi,
  play: async ({ userEvent }) => {
    const done = await decideAll(userEvent);
    await waitFor(() => expect(done).toHaveFocus());
    await expect(done).toHaveAccessibleDescription("Chose Approve on 2. 1 needs a look.");
  },
};

/**
 * Escape on the results closes as Done does, leaving selected the rows that still need a look
 * (quality web-10, f-35).
 */
export const EscapeOnResultsNarrowsTheSelection: Story = {
  beforeEach: mixedApi,
  play: async ({ args, userEvent }) => {
    await decideAll(userEvent);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(args.onClosed).toHaveBeenCalledWith(["row-32"]));
    await expect(args.onClosed).toHaveBeenCalledTimes(1);
  },
};
