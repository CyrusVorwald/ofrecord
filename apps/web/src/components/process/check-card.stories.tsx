import type { Check, ProcessDefinition } from "@ofrecord/schemas";
import type { StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { setSingleKeys } from "@/lib/actions";
import { inputKey } from "@/lib/check-draft";
import { formDetail, formList } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import {
  editorApi as api,
  editorMeta,
  editorQueries,
  FORM_ID,
  formRow,
  formVersion,
  never,
  opened,
  openIntake,
  PROJECT_ID,
  page,
  purchaseDefinition,
  sentinelOutcomes,
  sentinelSentences,
  settled,
  unfolded,
} from "@/testing/stories";

const reasonNamed: Check = {
  id: "reason-named",
  name: "Sentinel reason named",
  question: "Sentinel is the reason a placeholder?",
  answer: { type: "yes_no", expect: "no" },
  reads: [{ field: "reason" }],
  setting: "advise",
  advice: "Sentinel give the reason in a sentence.",
};
const quotedAmount: Check = {
  id: "quoted-amount",
  name: "Sentinel quoted amount",
  question: "Sentinel what total does the quote ask for?",
  answer: {
    type: "value",
    of: "amount",
    compare: { op: "=", with: { fact: "amount" }, within: 5 },
  },
  reads: [{ document: "quote", role: "signed" }, { fact: "amount" }, { field: "amount" }],
  setting: "require",
  threshold: 0.9,
};
const onQuote: Check = {
  id: "on-quote",
  name: "Sentinel vendor on quote",
  question: "Sentinel who issued the quote?",
  answer: { type: "yes_no" },
  reads: [{ document: "quote" }],
  setting: "decide",
  sample: 0.5,
};
const category: Check = {
  id: "category",
  name: "Sentinel category",
  question: "Sentinel what does the quote buy?",
  answer: {
    type: "choice",
    choices: [
      { id: "goods", label: "Sentinel goods" },
      { id: "services", label: "Sentinel services" },
    ],
    expect: ["goods"],
  },
  reads: [{ document: "quote" }, { returnReason: true }],
  setting: "advise",
};

/** The purchase request with a check on its intake form, two on its budget review, one on its quote. */
const checked: ProcessDefinition = {
  ...purchaseDefinition,
  requirements: purchaseDefinition.requirements.map((r) =>
    r.id === "budget"
      ? {
          ...r,
          checks: [quotedAmount, category],
          requires: { documents: [{ type: "quote", role: "signed" }, { type: "justification" }] },
        }
      : r,
  ),
  forms: [{ form: "purchase-request", checks: [reasonNamed] }],
  documentTypes: [{ type: "quote", checks: [onQuote] }],
};
const sentences = sentinelSentences(checked);
const checking = /POST .*\/process-check$/;
/** A check of the draft with `findings`, the sentinel sentences of the parts, and no changes. */
const answer = (findings: object[] = []) =>
  json(200, {
    findings,
    blocking: false,
    sentences,
    outcomes: sentinelOutcomes(checked),
    changes: [],
    change_parts: [],
    checks_unavailable: null,
    starts_with: null,
    role_holders: {},
  });
/** A 400 naming `message` at `path` under the definition. */
const refused = (path: (string | number)[], message: string) => () =>
  json(
    400,
    failure("invalid", "Check the fields marked.", {
      issues: [{ path: ["definition", ...path], message }],
    }),
  );

const meta = {
  title: "Process/Check card",
  ...editorMeta(api([], { draft: checked })),
  parameters: {
    ...editorMeta().parameters,
    // The intake form on version 2, whose fields a check may read.
    queries: [
      ...editorQueries(),
      [formList(PROJECT_ID).queryKey, page([formRow()])],
      [
        formDetail(FORM_ID).queryKey,
        { form: formRow(), current_version: formVersion(2), used_by: [] },
      ],
    ],
  },
};
export default meta;
type Story = StoryObj<typeof meta>;

type Canvas = ReturnType<typeof within>;
const budget = async (canvas: Canvas) => {
  const card = await canvas.findByRole("button", { name: /^Sentinel budget review/ });
  await userEvent.click(card);
  // Its Checks are a folded row (A15).
  return unfolded(canvas, "Sentinel budget review");
};
const card = (canvas: Canvas, name: RegExp) => canvas.getByRole("button", { name });
/** The intake form's check "Sentinel reason named", opened in the intake's card. */
const openReasonNamed = async (canvas: Canvas) => {
  await openIntake(canvas);
  await userEvent.click(await canvas.findByRole("button", { name: /^Sentinel reason named/ }));
  return opened(canvas, "Sentinel reason named");
};

/**
 * Closed, a check is its name and, muted, its setting: the intake form's under its select, a
 * requirement's in its open card, one stop of a roving focus over each place's checks.
 */
export const Closed: Story = {
  play: async ({ canvas }) => {
    // The intake form's checks are in the intake's card, the stack's first (AU-7).
    await openIntake(canvas);
    const intake = within(await canvas.findByRole("group", { name: "Checks on the intake form" }));
    await expect(
      intake.getByRole("button", { name: /^Sentinel reason named Advise$/ }),
    ).toBeVisible();
    await expect(intake.getByRole("button", { name: "Add check" })).toBeVisible();
    const checks = within((await budget(canvas)).getByRole("group", { name: "Checks" }));
    const amount = checks.getByRole("button", { name: /^Sentinel quoted amount Require$/ });
    amount.focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect(checks.getByRole("button", { name: /^Sentinel category Advise$/ })).toHaveFocus();
    await expect(amount).toHaveAttribute("tabindex", "-1");
    await userEvent.keyboard("{Alt>}{ArrowUp}{/Alt}");
    await waitFor(() =>
      expect(
        checks.getAllByRole("button", { name: /Advise$|Require$/ }).map((b) => b.textContent),
      ).toEqual(["Sentinel category Advise", "Sentinel quoted amount Require"]),
    );
  },
};

/**
 * A yes or no check opens into its fields in the spec's order, its name focused, the expected
 * answer and what it reads as saved; Escape closes it alone, focus back on its card.
 */
export const OpenYesOrNo: Story = {
  play: async ({ canvas }) => {
    const fields = await openReasonNamed(canvas);
    await expect(fields.getByRole("textbox", { name: "Name" })).toHaveFocus();
    await expect(fields.getByRole("textbox", { name: "Question" })).toHaveValue(
      "Sentinel is the reason a placeholder?",
    );
    await expect(fields.getByRole("combobox", { name: "Answer type" })).toHaveValue("yes_no");
    await expect(fields.getByRole("combobox", { name: "Expected answer" })).toHaveValue("no");
    await expect(fields.getByRole("button", { name: "Remove Sentinel reason" })).toBeVisible();
    await expect(fields.getByRole("combobox", { name: "Setting" })).toHaveValue("advise");
    await expect(
      within(fields.getByRole("combobox", { name: "Setting" }))
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Advise", "Require", "Decide"]);
    await expect(fields.getByRole("spinbutton", { name: "Threshold, 0 to 1" })).toHaveValue(null);
    // A share left to a person means something only to a check that decides.
    await expect(fields.queryByRole("spinbutton", { name: /^Sample/ })).toBeNull();
    await expect(fields.getByRole("textbox", { name: "Advice" })).toHaveValue(
      "Sentinel give the reason in a sentence.",
    );
    const order = [
      ...fields.getAllByRole("textbox"),
      ...fields.getAllByRole("combobox"),
      ...fields.getAllByRole("spinbutton"),
    ]
      .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
      .map((e) => e.getAttribute("aria-label") ?? (e as HTMLInputElement).labels?.[0]?.textContent);
    await expect(order).toEqual([
      "Name",
      "Question",
      "Answer type",
      "Expected answer",
      "Reads",
      "Setting",
      "Threshold, 0 to 1",
      "Advice",
    ]);
    await userEvent.selectOptions(fields.getByRole("combobox", { name: "Setting" }), "decide");
    await expect(fields.getByRole("spinbutton", { name: "Sample, share 0 to 1" })).toHaveValue(
      null,
    );
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: /^Sentinel reason named/ })).toHaveFocus(),
    );
  },
};

/**
 * A value check gives its kind, its comparison in the applicability's words, and the field or
 * fact it is compared with, facts and fields apart, and its margin.
 */
export const OpenValue: Story = {
  play: async ({ canvas }) => {
    const requirement = await budget(canvas);
    await userEvent.click(requirement.getByRole("button", { name: /^Sentinel quoted amount/ }));
    const fields = opened(canvas, "Sentinel quoted amount");
    await expect(fields.getByRole("combobox", { name: "Answer type" })).toHaveValue("value");
    await expect(fields.getByRole("combobox", { name: "Kind" })).toHaveValue("amount");
    const op = fields.getByRole("combobox", { name: "Comparison" });
    await expect(op).toHaveValue("=");
    await expect(
      within(op)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["is", "is at least", "is more than", "is at most", "is less than"]);
    const compared = fields.getByRole("combobox", { name: "Compared with" });
    await expect(compared).toHaveValue(inputKey({ fact: "amount" }));
    // Its groups name what each is, so an attribute and a field may share a label.
    await expect(
      within(within(compared).getByRole("group", { name: "Facts" })).getByRole("option", {
        name: "Sentinel amount",
      }),
    ).toBeInTheDocument();
    await expect(within(compared).getByRole("group", { name: "Fields" })).toBeInTheDocument();
    await userEvent.selectOptions(compared, inputKey({ field: "amount" }));
    await expect(compared).toHaveValue(inputKey({ field: "amount" }));
    await expect(
      fields.getByRole("spinbutton", { name: "Within, in the value's unit" }),
    ).toHaveValue(5);
    await expect(fields.getByRole("spinbutton", { name: "Threshold, 0 to 1" })).toHaveValue(0.9);
    // Each chip says what it reads: the document's type and role, and the kind where labels meet.
    for (const chip of [
      "Sentinel quote, signed",
      "Sentinel amount (attribute)",
      "Sentinel amount (field)",
    ])
      await expect(fields.getByRole("button", { name: `Remove ${chip}` })).toBeVisible();
  },
};

/** Compared with offers the form's Sentinel amount among its fields. */
const comparesWithAmount = (compared: HTMLElement) =>
  expect(
    within(within(compared).getByRole("group", { name: "Fields" })).getByRole("option", {
      name: "Sentinel amount",
    }),
  ).toBeInTheDocument();

/**
 * A check's fields are the form's current version's, read with the form alone: every version of
 * it is never read, so a failing read of them changes nothing (quality web-14, D-13).
 */
export const ReadsTheCurrentVersionOnly: Story = {
  beforeEach: api(
    [[/GET .*\/forms\/[^/]+\/versions/, () => json(500, failure("internal", "Sentinel."))]],
    { draft: checked },
  ),
  play: async ({ canvas }) => {
    const requirement = await budget(canvas);
    await userEvent.click(requirement.getByRole("button", { name: /^Sentinel quoted amount/ }));
    const fields = opened(canvas, "Sentinel quoted amount");
    const compared = fields.getByRole("combobox", { name: "Compared with" });
    await comparesWithAmount(compared);
  },
};

/** The meta's reads less the intake form's own, so a story's `get-form` answers it. */
const formUnread = () =>
  meta.parameters.queries.filter(
    ([key]) => JSON.stringify(key) !== JSON.stringify(formDetail(FORM_ID).queryKey),
  );
const formRead = /GET .*\/forms\/[^/?]+$/;
/** Whether the form's read fails, retries included, until Try again is pressed. */
let formFails = true;

/** A step's Check opened, its form's read on its way: the editor and the panel stay. */
async function openWhileReading(canvas: Canvas) {
  const requirement = await budget(canvas);
  await userEvent.click(requirement.getByRole("button", { name: /^Sentinel quoted amount/ }));
  await settled();
  await expect(canvas.getByRole("group", { name: "Sentinel budget review" })).toBeVisible();
  await expect(canvas.getByRole("button", { name: /^Publish/ })).toBeVisible();
}

/**
 * A step's Check opened while its form's fields are still being read waits inside its own card:
 * the editor and its side panel stay, rather than the page hiding and showing again until React
 * gives up (quality web-14 review, M1).
 */
export const FormReadPending: Story = {
  parameters: { queries: formUnread() },
  beforeEach: api([[formRead, never]], { draft: checked }),
  play: async ({ canvas }) => openWhileReading(canvas),
};

/**
 * The same read refused: the Check's card says so, with Try again, and the editor stays; Try again
 * reads the form again, and the card shows its fields (M1).
 */
export const FormReadFails: Story = {
  parameters: { queries: formUnread() },
  beforeEach: () => {
    formFails = true;
    return api(
      [
        [
          formRead,
          () =>
            formFails
              ? json(500, failure("internal", "Sentinel read failed."))
              : json(200, { form: formRow(), current_version: formVersion(2), used_by: [] }),
        ],
      ],
      { draft: checked },
    )();
  },
  play: async ({ canvas }) => {
    await openWhileReading(canvas);
    const panel = within(canvas.getByRole("group", { name: "Sentinel budget review" }));
    await expect(await panel.findByRole("alert")).toHaveTextContent("Sentinel read failed.");
    formFails = false;
    await userEvent.click(panel.getByRole("button", { name: "Try again" }));
    const compared = await panel.findByRole("combobox", { name: "Compared with" });
    await comparesWithAmount(compared);
    await expect(panel.queryByRole("alert")).toBeNull();
  },
};

/**
 * A form's own Check opened while its form's read fails says so in its card in the side panel,
 * under its name, not in the stack under its row (quality web-14 re-check).
 */
export const FormCheckReadFails: Story = {
  parameters: { queries: formUnread() },
  beforeEach: api([[formRead, () => json(500, failure("internal", "Sentinel read failed."))]], {
    draft: checked,
  }),
  play: async ({ canvas }) => {
    const card = await openReasonNamed(canvas);
    await expect(await card.findByRole("alert")).toHaveTextContent("Sentinel read failed.");
    await expect(card.getByRole("textbox", { name: "Name" })).toBeVisible();
  },
};

/**
 * Named choices each have a label and whether they raise no concern; Add choice adds an empty one
 * and Remove takes one away with its mark.
 */
export const OpenChoices: Story = {
  play: async ({ canvas }) => {
    const requirement = await budget(canvas);
    await userEvent.click(requirement.getByRole("button", { name: /^Sentinel category/ }));
    const fields = opened(canvas, "Sentinel category");
    const choices = within(fields.getByRole("group", { name: "Choices" }));
    await expect(choices.getByRole("textbox", { name: "Choice 1" })).toHaveValue("Sentinel goods");
    await expect(
      choices.getByRole("checkbox", { name: "Raises no concern: Sentinel goods" }),
    ).toBeChecked();
    await expect(
      choices.getByRole("checkbox", { name: "Raises no concern: Sentinel services" }),
    ).not.toBeChecked();
    await expect(fields.getByRole("button", { name: "Remove Reason for return" })).toBeVisible();
    await userEvent.click(choices.getByRole("button", { name: "Add choice" }));
    const added = choices.getByRole("textbox", { name: "Choice 3" });
    await expect(added).toHaveValue("");
    await waitFor(() => expect(added).toHaveFocus());
    await expect(
      choices.getByRole("checkbox", { name: "Raises no concern: Choice 3" }),
    ).toBeVisible();
    // Removing a choice focuses the next label, else the one before, else Add choice.
    await userEvent.click(choices.getByRole("button", { name: "Remove choice 1" }));
    const first = choices.getByRole("textbox", { name: "Choice 1" });
    await expect(first).toHaveValue("Sentinel services");
    await waitFor(() => expect(first).toHaveFocus());
    await expect(choices.queryByRole("checkbox", { checked: true })).toBeNull();
    await userEvent.click(choices.getByRole("button", { name: "Remove choice 2" }));
    await waitFor(() => expect(choices.getByRole("textbox", { name: "Choice 1" })).toHaveFocus());
    await userEvent.click(choices.getByRole("button", { name: "Remove choice 1" }));
    await waitFor(() => expect(choices.getByRole("button", { name: "Add choice" })).toHaveFocus());
  },
};

const decides = {
  code: "check-decides-judgement",
  level: "blocking",
  message: "Sentinel quoted amount cannot decide sentinel budget review.",
  checkIds: ["quoted-amount"],
  requirementIds: ["budget"],
};
const reads = {
  code: "check-reads",
  level: "ok",
  message: "Sentinel quoted amount sends the quote to the model.",
  checkIds: ["quoted-amount"],
  requirementIds: ["budget"],
};
const separation = {
  code: "check-weakens-separation",
  level: "warning",
  message:
    "Sentinel quoted amount may decide sentinel budget review, so sentinel documents will not be compared with a person's decision.",
  checkIds: ["quoted-amount"],
  requirementIds: ["budget", "documents"],
};
/** An open card's whole box, its findings with it, by its name. */
const box = (canvas: Canvas, name: string) =>
  within(canvas.getByRole("group", { name }).parentElement as HTMLElement);

/**
 * A finding about a check opens its requirement and then its card from the report, focus on the
 * check's name; the open card shows every finding about it as the report does, what blocks first
 * and the ok ones muted, and its requirement's card repeats none, while the other requirement a
 * finding names shows it too.
 */
export const WithFindings: Story = {
  beforeEach: api([[checking, () => answer([decides, reads, separation])]], { draft: checked }),
  play: async ({ canvas }) => {
    const report = within(canvas.getByRole("region", { name: "Verification report" }));
    await userEvent.click(await report.findByRole("button", { name: decides.message }));
    const fields = opened(canvas, "Sentinel quoted amount");
    await waitFor(() => expect(fields.getByRole("textbox", { name: "Name" })).toHaveFocus());
    const card = box(canvas, "Sentinel quoted amount");
    await expect(card.getByText("Blocks saving")).toBeVisible();
    await expect(card.getByText(decides.message).closest(".text-foreground")).not.toBeNull();
    await expect(card.getByText(separation.message).closest(".text-foreground")).not.toBeNull();
    await expect(card.getByText(reads.message).closest(".text-foreground")).toBeNull();
    // In the report and on the check's card, not on the requirement's; the status says it after its count.
    await expect(canvas.getAllByText(decides.message)).toHaveLength(2);
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Escape}");
    await userEvent.click(canvas.getByRole("button", { name: /^Sentinel documents/ }));
    // A step's own findings lead its panel, over its fields (review S9).
    const panel = within(document.querySelector("[data-card-panel]") as HTMLElement);
    await expect(panel.getByText(separation.message)).toBeVisible();
  },
};

/**
 * A problem the server names at a check's field shows there, as every field's does; closed, the
 * check's card and its requirement's carry it, and the report lists it with a press that opens
 * both and puts focus on the field.
 */
export const ProblemTwoCardsDeep: Story = {
  beforeEach: api(
    [[checking, refused(["requirements", 1, "checks", 0, "question"], "Enter a question.")]],
    { draft: checked },
  ),
  play: async ({ canvas }) => {
    const report = within(canvas.getByRole("region", { name: "Verification report" }));
    await expect(await report.findByText("Fix the marked fields to see the report.")).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: /^Sentinel budget review.*Enter a question\.$/ }),
    ).toBeVisible();
    await userEvent.click(report.getByRole("button", { name: "Enter a question." }));
    const question = opened(canvas, "Sentinel quoted amount").getByRole("textbox", {
      name: "Question",
    });
    await waitFor(() => expect(question).toHaveFocus());
    await expect(question).toHaveAccessibleDescription("Enter a question.");
    await userEvent.keyboard("{Escape}");
    await expect(
      canvas.getByRole("button", { name: /^Sentinel quoted amount Require Enter a question\.$/ }),
    ).toHaveFocus();
    await expect(card(canvas, /^Sentinel category Advise$/)).toBeVisible();
  },
};

/** A problem no field of the check draws, as at most 20 choices or its id, still reaches its card. */
export const ProblemAtChoices: Story = {
  beforeEach: api(
    [
      [
        checking,
        () =>
          json(
            400,
            failure("invalid", "Check the fields marked.", {
              issues: [
                {
                  path: ["definition", "requirements", 1, "checks", 1, "answer", "choices"],
                  message: "A check offers at most 20 choices.",
                },
                {
                  path: ["definition", "requirements", 1, "checks", 1, "id"],
                  message: "Sentinel the id is kept.",
                },
              ],
            }),
          ),
      ],
    ],
    { draft: checked },
  ),
  play: async ({ canvas }) => {
    const report = within(canvas.getByRole("region", { name: "Verification report" }));
    await userEvent.click(await report.findByRole("button", { name: "Sentinel the id is kept." }));
    const fields = opened(canvas, "Sentinel category");
    await waitFor(() => expect(fields.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await expect(fields.getByText("A check offers at most 20 choices.")).toBeVisible();
    await expect(fields.queryByText("Sentinel the id is kept.")).toBeNull();
  },
};

/**
 * Switching the answer type replaces the answer with an empty one of the new type: a score's
 * bounds empty, a value compared with nothing until one is chosen.
 */
export const SwitchAnswerType: Story = {
  play: async ({ canvas }) => {
    const fields = await openReasonNamed(canvas);
    const type = fields.getByRole("combobox", { name: "Answer type" });
    await userEvent.selectOptions(type, "score");
    for (const name of ["Minimum", "Maximum", "Least with no concern"])
      await expect(fields.getByRole("spinbutton", { name })).toHaveValue(null);
    await expect(fields.queryByRole("combobox", { name: "Expected answer" })).toBeNull();
    await userEvent.type(fields.getByRole("spinbutton", { name: "Maximum" }), "10");
    await expect(fields.getByRole("spinbutton", { name: "Maximum" })).toHaveValue(10);
    await userEvent.selectOptions(type, "value");
    await expect(fields.queryByRole("spinbutton", { name: "Maximum" })).toBeNull();
    const compared = fields.getByRole("combobox", { name: "Compared with" });
    await expect(compared).toHaveValue(inputKey({ field: "" }));
    await expect(fields.getByRole("combobox", { name: "Kind" })).toHaveValue("number");
    await userEvent.selectOptions(type, "choice");
    await expect(fields.getByRole("group", { name: "Choices" })).toBeVisible();
  },
};

/**
 * A share and a margin, never negative, open the decimal keypad on a phone; a score's bounds keep
 * the number keyboard, since a bound may be negative and the decimal keypad has no minus sign.
 */
export const NumberKeypads: Story = {
  play: async ({ canvas }) => {
    const fields = await openReasonNamed(canvas);
    await userEvent.selectOptions(fields.getByRole("combobox", { name: "Setting" }), "decide");
    for (const name of ["Threshold, 0 to 1", "Sample, share 0 to 1"])
      await expect(fields.getByRole("spinbutton", { name })).toHaveAttribute(
        "inputmode",
        "decimal",
      );
    await userEvent.selectOptions(fields.getByRole("combobox", { name: "Answer type" }), "score");
    for (const name of ["Minimum", "Maximum", "Least with no concern"])
      await expect(fields.getByRole("spinbutton", { name })).not.toHaveAttribute("inputmode");
    await userEvent.keyboard("{Escape}");
    const requirement = await budget(canvas);
    await userEvent.click(requirement.getByRole("button", { name: /^Sentinel quoted amount/ }));
    await expect(
      opened(canvas, "Sentinel quoted amount").getByRole("spinbutton", {
        name: "Within, in the value's unit",
      }),
    ).toHaveAttribute("inputmode", "decimal");
  },
};

const formFinding = {
  code: "check-reads",
  level: "warning",
  message: "Sentinel reason named sends the reason to the model.",
  checkIds: ["reason-named"],
};
const quoteFinding = {
  code: "check-unproven",
  level: "warning",
  message: "Sentinel vendor on quote decides without enough scored runs.",
  checkIds: ["on-quote"],
};

/** A finding about a form's check, or a document type's, opens that check where it is held. */
export const RailOpensFormAndDocumentChecks: Story = {
  beforeEach: api([[checking, () => answer([formFinding, quoteFinding])]], { draft: checked }),
  play: async ({ canvas }) => {
    const report = within(canvas.getByRole("region", { name: "Verification report" }));
    await userEvent.click(await report.findByRole("button", { name: formFinding.message }));
    await waitFor(() =>
      expect(
        opened(canvas, "Sentinel reason named").getByRole("textbox", { name: "Name" }),
      ).toHaveFocus(),
    );
    await userEvent.click(report.getByRole("button", { name: quoteFinding.message }));
    const fields = opened(canvas, "Sentinel vendor on quote");
    await waitFor(() => expect(fields.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await expect(fields.getByRole("spinbutton", { name: "Sample, share 0 to 1" })).toHaveValue(0.5);
    // One check card is open at a time across the page.
    await expect(canvas.queryByRole("group", { name: "Sentinel reason named" })).toBeNull();
  },
};

/**
 * On a phone the open card's screen hears J and K itself, outside a field, and only while
 * single-letter keys are on: with them off, J moves nothing; on again, J opens the next part
 * (KB-7, review S4).
 */
export const PanelKeysFollowSingleKeys: Story = {
  name: "Panel keys follow single keys",
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /^Sentinel budget review/ }));
    const title = await waitFor(() => {
      const at = document.getElementById("card-panel-title");
      expect(at).not.toBeNull();
      return at as HTMLElement;
    });
    await expect(title).toHaveTextContent("Sentinel budget review");
    setSingleKeys(false);
    try {
      title.focus();
      await userEvent.keyboard("j");
      await expect(title).toHaveTextContent("Sentinel budget review");
    } finally {
      setSingleKeys(true);
    }
    title.focus();
    await userEvent.keyboard("j");
    await waitFor(() =>
      expect(document.getElementById("card-panel-title")).not.toHaveTextContent(
        "Sentinel budget review",
      ),
    );
  },
};
