import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";
import { setSingleKeys } from "@/lib/actions";
import { unsentList } from "@/lib/unsent";
import { commandResult, failure, json } from "@/testing/fixtures";
import { expectStill, openSheet } from "@/testing/stability";
import {
  asked,
  CASE_ID,
  caseQueries,
  checkRun,
  commandApi,
  decideDraft,
  held,
  heldCheck,
  mockApi,
  narrowDecision,
  never,
  offline,
  PROJECT_ID,
  people,
  phone,
  posted,
  preview,
  previews,
  release,
  requirement,
  requirementOf,
  storyCase,
  unsentSaved,
  vendorNamed,
} from "@/testing/stories";
import { DecisionPanel } from "./decision-panel";

const detail = storyCase();

const meta = {
  title: "Case/Decision",
  component: DecisionPanel,
  parameters: { queries: caseQueries() },
  args: { detail, requirement: requirementOf(detail, "budget"), onDecided: fn() },
  beforeEach: () => mockApi([previews]),
  decorators: [narrowDecision],
} satisfies Meta<typeof DecisionPanel>;
export default meta;
type Story = StoryObj<typeof meta>;
type Context = Parameters<NonNullable<Story["play"]>>[0];
const decideAnswers = (answer: () => Response | Promise<Response>) => () =>
  mockApi([previews, [/POST .*\/decide$/, answer]]);
/** Presses Approve once its confirmation shows, as a judgement is sent. */
const approve = async ({ canvas, userEvent }: Context) => {
  await canvas.findByText("Sentinel confirm Approve.");
  await userEvent.click(canvas.getByRole("button", { name: "Approve" }));
};
/** The open layer of an Outcome: its popover, over the page. */
const layer = async (name: string) => {
  const box = await screen.findByRole("dialog", { name });
  // Settled past its opening fade, which reads as not visible.
  await waitFor(() => expect(box).toBeVisible());
  return box;
};
/** Opens `outcome`'s layer from its button, and answers its form. */
const openLayer = async ({ canvas, userEvent }: Context, button: string, title = button) => {
  await userEvent.click(canvas.getByRole("button", { name: button }));
  return layer(title);
};
/** Sends `outcome` from its open layer once its confirmation shows there. */
const sendFrom = async (box: HTMLElement, outcome: string, { userEvent }: Context) => {
  await within(box).findByText(`Sentinel confirm ${outcome}.`);
  await userEvent.click(within(box).getByRole("button", { name: outcome }));
};
/** Opens Reject's layer, writes `words` over what it held, and sends it. */
const rejectWith = async (context: Context, words: string) => {
  const box = await openLayer(context, "Reject");
  const reason = within(box).getByRole("textbox", { name: "Reason" });
  await context.userEvent.clear(reason);
  await context.userEvent.type(reason, words);
  await sendFrom(box, "Reject", context);
  return { box, reason };
};
/** Waits for every layer to close, as a decision sent or Escape closes it. */
const closed = () =>
  waitFor(() =>
    expect(document.body.querySelector("[data-base-ui-focus-guard], [role=dialog]")).toBeNull(),
  );
/** Each control's box, by its name, to show that nothing moved. */

/**
 * One row of Outcomes, the satisfying one first, then Return, Reject, and "Add a note"; no field
 * stands above them. Approve's confirmation is under the row and describes it.
 */
export const Ready: Story = {
  play: async ({ canvas }) => {
    await canvas.findByText("Sentinel confirm Approve.");
    const buttons = canvas.getAllByRole("button");
    await expect(buttons.map((b) => b.innerText)).toEqual([
      "Approve",
      "Return",
      "Reject",
      "Add a note",
    ]);
    await expect(await canvas.findByText("Sentinel confirm Approve.")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Approve" })).toHaveAccessibleDescription(
      "Sentinel confirm Approve.",
    );
    await expect(canvas.queryByRole("textbox")).toBeNull();
    // Return and Reject open their layers, which say so.
    for (const name of ["Return", "Reject"])
      await expect(canvas.getByRole("button", { name })).toHaveAttribute("aria-expanded", "false");
    // The confirmation is tied to its button, not announced.
    await expect(canvas.getByText("Sentinel confirm Approve.").closest("[aria-live]")).toBeNull();
  },
};

/**
 * Hovering and focusing an Outcome render nothing, so nothing moves under the pointer: they ask
 * for its dry run alone, ready for its layer.
 */
export const NothingMovesOnHover: Story = {
  name: "Nothing moves on hover, focus or press",
  beforeEach: () => commandApi(previews[1])(),
  play: async ({ canvas }) => {
    await canvas.findByText("Sentinel confirm Approve.");
    const returning = canvas.getByRole("button", { name: "Return" });
    await expectStill(returning, "hover");
    await waitFor(() => expect(asked.map((b) => b.outcome)).toContain("Return"));
    await expectStill(canvas.getByRole("button", { name: "Reject" }), "focus");
    await waitFor(() => expect(asked.map((b) => b.outcome)).toContain("Reject"));
    await expect(canvas.queryByRole("textbox")).toBeNull();
    // Each dry run is asked without a reason.
    await expect(asked.every((b) => !("rationale" in b))).toBe(true);
    // A press opens the layer over the page, and moves nothing in it.
    await expectStill(returning, "press");
    await expect(returning).toHaveAttribute("aria-expanded", "true");
    await layer("Return");
    await userEvent.keyboard("{Escape}");
    await closed();
  },
};

/**
 * Evidence still missing: the server refuses Approve for certain, so it is disabled, described by
 * why; Return and Reject stay.
 */
export const EvidenceMissing: Story = {
  name: "Evidence missing",
  args: {
    requirement: {
      ...requirementOf(detail, "budget"),
      evidence: {
        ...requirementOf(detail, "budget").evidence,
        missing: ["Sentinel the quote is missing."],
      },
    },
    fileLeads: true,
  },
  play: async ({ canvas }) => {
    const approve = canvas.getByRole("button", { name: "Approve" });
    // Disabled as Base UI disables it: still focusable, so its description is read.
    await expect(approve).toHaveAttribute("aria-disabled", "true");
    await expect(approve).toHaveAccessibleDescription("Sentinel the quote is missing.");
    for (const name of ["Return", "Reject"])
      await expect(canvas.getByRole("button", { name })).not.toHaveAttribute(
        "aria-disabled",
        "true",
      );
  },
};

/**
 * For a delegator under a delegation in force (2): "Decide for Sam Lee" over the Outcomes the
 * delegated action allows, and each body names whom the decision is for.
 */
export const OnBehalf: Story = {
  name: "On behalf",
  args: {
    onBehalfOf: people.sam.id,
    detail: storyCase({
      evaluation: {
        actions: [
          {
            command: "decide",
            requirementId: "budget",
            outcomes: ["Approve", "Return"],
            authority: "delegation",
            onBehalfOf: people.sam.id,
          },
        ],
      },
    }),
  },
  beforeEach: () => commandApi(previews[1], () => json(200, commandResult(detail)))(),
  play: async (context) => {
    const { canvas } = context;
    await expect(canvas.getByText("Decide for Sam Lee")).toBeVisible();
    await canvas.findByText("Sentinel confirm Approve.");
    await expect(canvas.getAllByRole("button").map((b) => b.innerText)).toEqual([
      "Approve",
      "Return",
      "Add a note",
    ]);
    await approve(context);
    await waitFor(() => expect(posted).toHaveLength(1));
    await expect(asked[0]).toMatchObject({ on_behalf_of: people.sam.id });
    await expect(posted[0]).toMatchObject({ outcome: "Approve", on_behalf_of: people.sam.id });
  },
};

/**
 * Return opens its layer above its button with the reason focused, its own confirmation, and its
 * send: two presses and the words. Typing the reason asks for no dry run again, since the words
 * change nothing it reports; Cmd or Ctrl with Enter sends with the reason.
 */
export const ReturnInItsLayer: Story = {
  name: "Return in its layer",
  beforeEach: () => commandApi(previews[1], () => json(200, commandResult(detail)))(),
  play: async (context) => {
    const { userEvent } = context;
    const box = await openLayer(context, "Return");
    const reason = within(box).getByRole("textbox", { name: "Reason" });
    await waitFor(() => expect(reason).toHaveFocus());
    // The hint is the chosen Outcome's, never the set's.
    await expect(reason).toHaveAccessibleDescription("Required.");
    const shown = await within(box).findByText("Sentinel confirm Return.");
    await waitFor(() => expect(shown).toBeVisible());
    const send = within(box).getByRole("button", { name: "Return" });
    await expect(send).toHaveAccessibleDescription(/Sentinel confirm Return\./);
    const before = asked.length;
    await userEvent.type(reason, "The quote is for the wrong desks.");
    await new Promise((resolve) => setTimeout(resolve, 500));
    await expect(asked).toHaveLength(before);
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(posted).toHaveLength(1));
    await expect(posted[0]).toMatchObject({
      outcome: "Return",
      rationale: "The quote is for the wrong desks.",
    });
    await closed();
  },
};

/** On a phone the layer is a sheet at the foot of the screen, its send in reach. */
export const ReturnSheetOnAPhone: Story = {
  name: "Return as a sheet on a phone",
  globals: phone,
  play: async ({ canvas }) => {
    const sheet = await openSheet(
      canvas.getByRole("button", { name: "Return" }),
      "dialog",
      "Return",
    );
    await expect(within(sheet).getByRole("textbox", { name: "Reason" })).toBeVisible();
    await expect(within(sheet).getByRole("button", { name: /Return|Checking/ })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await closed();
  },
};

/**
 * Inside the decision, 1 puts focus on Approve, and 2 and 3 open Return's and Reject's layers;
 * nothing is sent. Escape closes a layer, keeps its words, and puts focus back on its Outcome.
 */
export const Keys: Story = {
  beforeEach: () => commandApi(previews[1])(),
  play: async ({ canvas, userEvent }) => {
    await canvas.findByText("Sentinel confirm Approve.");
    canvas.getByRole("button", { name: "Approve" }).focus();
    await userEvent.keyboard("3");
    const box = await layer("Reject");
    const reason = within(box).getByRole("textbox", { name: "Reason" });
    await waitFor(() => expect(reason).toHaveFocus());
    await userEvent.type(reason, "Over budget.");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await expect(canvas.getByRole("button", { name: "Reject" })).toHaveFocus();
    await userEvent.keyboard("2");
    const back = await layer("Return");
    await expect(within(back).getByRole("textbox", { name: "Reason" })).toHaveValue("Over budget.");
    // Inside the layer the digits are the layer's own: 3 on its Cancel opens nothing else.
    within(back).getByRole("button", { name: "Cancel" }).focus();
    await userEvent.keyboard("3");
    await expect(screen.queryByRole("dialog", { name: "Reject" })).toBeNull();
    await expect(back).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.keyboard("1");
    await expect(canvas.getByRole("button", { name: "Approve" })).toHaveFocus();
    await expect(posted).toEqual([]);
    await closed();
  },
};

/** With single-key shortcuts off (KB-7), a digit inside the decision opens nothing. */
export const KeysOff: Story = {
  name: "Keys off",
  beforeEach: () => commandApi(previews[1])(),
  play: async ({ canvas, userEvent }) => {
    await canvas.findByText("Sentinel confirm Approve.");
    setSingleKeys(false);
    try {
      canvas.getByRole("button", { name: "Approve" }).focus();
      await userEvent.keyboard("3");
      await new Promise((resolve) => setTimeout(resolve, 200));
      await expect(screen.queryByRole("dialog")).toBeNull();
      await expect(canvas.getByRole("button", { name: "Approve" })).toHaveFocus();
    } finally {
      setSingleKeys(true);
    }
  },
};

/**
 * A note written under "Add a note" and kept through Escape waits on Approve ("Edit note") and is
 * sent with it from the row, never erased unsent (review S1).
 */
export const NoteKept: Story = {
  name: "Note kept through Escape",
  beforeEach: () => commandApi(previews[1], () => json(200, commandResult(detail)))(),
  play: async (context) => {
    const { canvas, userEvent } = context;
    const box = await openLayer(context, "Add a note", "Approve");
    await userEvent.type(within(box).getByRole("textbox", { name: "Reason" }), "Per the call.");
    await userEvent.keyboard("{Escape}");
    await closed();
    const edit = canvas.getByRole("button", { name: "Edit note" });
    await expect(edit).toBeVisible();
    await canvas.findByText("Sentinel confirm Approve.");
    await userEvent.click(canvas.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(posted).toHaveLength(1));
    await expect(posted[0]).toMatchObject({ outcome: "Approve", rationale: "Per the call." });
  },
};

/** From no control, as from the requirement's heading, 2 opens Return's layer: 2 keys to Return (S8). */
export const DigitFromNoControl: Story = {
  name: "Digit from no control",
  beforeEach: () => commandApi(previews[1])(),
  play: async ({ canvas, userEvent }) => {
    await canvas.findByText("Sentinel confirm Approve.");
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("2");
    await layer("Return");
    await userEvent.keyboard("{Escape}");
    await closed();
  },
};

/** "Add a note" opens Approve's layer: a note, Approve's confirmation, and Approve, which sends it. */
export const AddANote: Story = {
  name: "Add a note",
  beforeEach: () => commandApi(previews[1], () => json(200, commandResult(detail)))(),
  play: async (context) => {
    const { userEvent } = context;
    const box = await openLayer(context, "Add a note", "Approve");
    const note = within(box).getByRole("textbox", { name: "Reason" });
    await expect(note).toHaveAccessibleDescription("Optional.");
    await userEvent.type(note, "Within budget.");
    const shown = await within(box).findByText("Sentinel confirm Approve.");
    await waitFor(() => expect(shown).toBeVisible());
    await userEvent.click(within(box).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(posted).toHaveLength(1));
    await expect(posted[0]).toMatchObject({ outcome: "Approve", rationale: "Within budget." });
    await closed();
  },
};

/** A submission is not a judgement: what it changes, when it changes anything. */
export const ASubmission: Story = {
  name: "A submission",
  args: {
    requirement: requirement({
      id: "documents",
      name: "Quote",
      kind: "submission",
      outcomes: [{ name: "Submit", effect: "satisfies", rationaleRequired: false }],
    }),
    detail: storyCase({
      evaluation: {
        actions: [{ command: "decide", requirementId: "documents", outcomes: ["Submit"] }],
      },
    }),
  },
  beforeEach: () =>
    mockApi([
      [
        /\?dry_run=true$/,
        () =>
          json(200, preview("Sentinel confirm Submit.", ["Sentinel this opens Budget review."])),
      ],
    ]),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Sentinel this opens Budget review.")).toBeVisible();
    await expect(canvas.queryByText("Sentinel confirm Submit.")).toBeNull();
    await expect(canvas.getAllByRole("button").map((b) => b.innerText)).toEqual([
      "Submit",
      "Add a note",
    ]);
  },
};

/** At once: "Sending", busy, disabled, the other Outcomes disabled too, and it is announced. */
export const Sending: Story = {
  beforeEach: decideAnswers(never),
  play: async (context) => {
    const { canvas } = context;
    await approve(context);
    const sending = canvas.getByRole("button", { name: "Sending" });
    await expect(sending).toHaveAttribute("aria-busy", "true");
    await expect(sending).toHaveAttribute("aria-disabled", "true");
    await expect(canvas.getByRole("button", { name: "Reject" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await expect(canvas.getByRole("status")).toHaveTextContent("Sending");
  },
};

/**
 * A review or approval (tier 4) is never sent unseen: while Approve's confirmation is out it reads
 * "Checking…", and a press sends nothing and is not kept for later; once it shows, one press sends.
 * The label keeps the button's width, so nothing beside it moves.
 */
export const Checking: Story = {
  name: "Checking",
  beforeEach: () => commandApi(held(previews[1]), () => json(200, commandResult(detail)))(),
  play: async ({ canvas, userEvent }) => {
    const button = await canvas.findByRole("button", { name: "Checking…" });
    await expect(button).toHaveAttribute("aria-disabled", "true");
    const width = button.getBoundingClientRect().width;
    await userEvent.click(button);
    // The dropped press says why, under the row (review S9).
    await expect(
      await canvas.findByText("Still checking what Approve does. Press it again once that shows."),
    ).toBeVisible();
    release();
    const ready = await canvas.findByRole("button", { name: "Approve" });
    await expect(ready.getBoundingClientRect().width).toBe(width);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect(posted).toEqual([]);
    await userEvent.click(ready);
    await waitFor(() => expect(posted).toHaveLength(1));
  },
};

/**
 * A press that began while "Checking…" showed sends nothing, even when the confirmation arrives
 * before the button is let go: what it would send was not on screen as it began.
 */
export const PressBeganWhileChecking: Story = {
  name: "Press began while checking",
  beforeEach: () => commandApi(held(previews[1]))(),
  play: async ({ canvas, userEvent }) => {
    const button = await canvas.findByRole("button", { name: "Checking…" });
    await userEvent.pointer({ keys: "[MouseLeft>]", target: button });
    release();
    await canvas.findByRole("button", { name: "Approve" });
    await userEvent.pointer({ keys: "[/MouseLeft]", target: button });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect(posted).toEqual([]);
  },
};

/**
 * A press begun on "Checking…" and let go off the button decides nothing, and is forgotten with
 * its gesture: once the confirmation shows, Cmd or Ctrl with Enter sends, once (review B1).
 */
export const DraggedOffThenKey: Story = {
  name: "A press dragged off, then the key",
  beforeEach: () => commandApi(held(previews[1]), () => json(200, commandResult(detail)))(),
  play: async (context) => {
    const box = await openLayer(context, "Return");
    const send = await within(box).findByRole("button", { name: "Checking…" });
    const reason = within(box).getByLabelText("Reason");
    const { userEvent } = context;
    await userEvent.pointer([
      { keys: "[MouseLeft>]", target: send },
      { target: reason },
      { keys: "[/MouseLeft]", target: reason },
    ]);
    release();
    await within(box).findByText("Sentinel confirm Return.");
    await userEvent.click(reason);
    await userEvent.keyboard("Wrong desks.");
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(posted).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect(posted).toHaveLength(1);
    await closed();
  },
};

/**
 * A press made while "Sending" and swallowed leaves nothing behind: after the server's 409 the
 * confirmation is asked for again, and Cmd or Ctrl with Enter while "Checking…" sends nothing
 * (review B1).
 */
export const SwallowedThenConflict: Story = {
  name: "A press while sending, a conflict, then the key",
  beforeEach: () => {
    let returns = 0;
    return commandApi(
      (request, body) =>
        body.outcome !== "Return" || returns++ === 0 ? previews[1](request, body) : never(),
      held(() =>
        json(
          409,
          failure("conflict", "Sentinel the case changed since you last saw it.", {
            current: storyCase(),
            changes: ["Sentinel Sam Lee added a comment."],
          }),
        ),
      ),
    )();
  },
  play: async (context) => {
    const { userEvent } = context;
    const box = await openLayer(context, "Return");
    await userEvent.type(within(box).getByRole("textbox", { name: "Reason" }), "Wrong desks.");
    await sendFrom(box, "Return", context);
    const sending = await within(box).findByRole("button", { name: "Sending" });
    await userEvent.pointer([{ keys: "[MouseLeft>]", target: sending }, { keys: "[/MouseLeft]" }]);
    release();
    await within(box).findByText("Sentinel the case changed since you last saw it.");
    await within(box).findByRole("button", { name: "Checking…" });
    within(box).getByRole("textbox", { name: "Reason" }).focus();
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect(posted).toHaveLength(1);
    await userEvent.keyboard("{Escape}");
    await closed();
  },
};

/**
 * A missing reason comes back at the field in the layer, marked invalid, with the text kept, and
 * is said there once; typing a reason clears the mark.
 */
export const MissingReason: Story = {
  name: "Missing reason",
  beforeEach: () => {
    const refused = () =>
      json(
        422,
        failure("refused", "Sentinel Reject needs a reason.", {
          refusal: { code: "rationale-required", message: "Sentinel Reject needs a reason." },
        }),
      );
    return mockApi([previews, [/POST .*\/decide$/, refused]]);
  },
  play: async (context) => {
    const { userEvent } = context;
    const { reason } = await rejectWith(context, "   ");
    await waitFor(() => expect(reason).toHaveAttribute("aria-invalid", "true"));
    await expect(reason).toHaveAccessibleDescription(/Sentinel Reject needs a reason\./);
    await expect(reason).toHaveValue("   ");
    await expect(screen.getAllByText(/Sentinel Reject needs a reason\./)).toHaveLength(1);
    await userEvent.type(reason, "x");
    await expect(reason).not.toHaveAttribute("aria-invalid", "true");
    await expect(reason).toHaveValue("   x");
  },
};

/** A case whose Budget review may be approved with either of two conditions (2). */
const conditionOutcome = (name: string, conditionHint: string) =>
  ({ name, effect: "satisfies_with_condition", rationaleRequired: false, conditionHint }) as const;
const conditional = storyCase({
  evaluation: {
    requirements: detail.evaluation.requirements.map((r) =>
      r.id === "budget"
        ? {
            ...r,
            outcomes: [
              ...r.outcomes.slice(0, 1),
              conditionOutcome(
                "Approve with conditions",
                "Sentinel name what the vendor must send.",
              ),
              conditionOutcome(
                "Approve until closed",
                "Sentinel name what must come before closing.",
              ),
              ...r.outcomes.slice(1),
            ],
          }
        : r,
    ),
    actions: [
      {
        command: "decide",
        requirementId: "budget",
        outcomes: [
          "Approve",
          "Approve with conditions",
          "Approve until closed",
          "Return",
          "Reject",
        ],
        authority: "eligibility",
      },
    ],
  },
});

/**
 * An Outcome that sets a condition opens its layer with the Condition field, described by its own
 * hint; a missing condition comes back at the field, announced, and the text goes with that
 * Outcome alone. The condition, unlike the reason, is checked again once it stops changing.
 */
export const WithCondition: Story = {
  name: "With a condition",
  args: { detail: conditional, requirement: requirementOf(conditional, "budget") },
  beforeEach: () =>
    commandApi(previews[1], (_request, body) =>
      body.condition_text
        ? json(200, commandResult(detail))
        : json(
            422,
            failure("refused", "Sentinel a condition is needed.", {
              refusal: { code: "condition-required", message: "Sentinel a condition is needed." },
            }),
          ),
    )(),
  play: async (context) => {
    const { userEvent } = context;
    const box = await openLayer(context, "Approve with conditions");
    const field = within(box).getByRole("textbox", { name: "Condition" });
    await expect(field).toHaveAccessibleDescription("Sentinel name what the vendor must send.");
    await sendFrom(box, "Approve with conditions", context);
    await waitFor(() => expect(field).toHaveAttribute("aria-invalid", "true"));
    await expect(screen.getAllByText(/Sentinel a condition is needed\./)).toHaveLength(1);
    const before = asked.length;
    await userEvent.type(field, "Provide the insurance certificate");
    await expect(field).not.toHaveAttribute("aria-invalid", "true");
    // The condition is checked once it stops changing, as typed then.
    await waitFor(() =>
      expect(asked.slice(before).map((b) => b.condition_text)).toContain(
        "Provide the insurance certificate",
      ),
    );
    const send = within(box).getByRole("button", { name: "Approve with conditions" });
    await waitFor(() => expect(send).not.toHaveAttribute("aria-disabled", "true"));
    await userEvent.click(send);
    await waitFor(() => expect(posted).toHaveLength(2));
    await expect(posted[1]).toMatchObject({
      outcome: "Approve with conditions",
      condition_text: "Provide the insurance certificate",
    });
    await expect(asked.filter((b) => b.outcome === "Approve").every((b) => !b.condition_text)).toBe(
      true,
    );
    await closed();
  },
};

/** Another refusal is shown at the panel, without a reference: there is nothing to report. */
export const Refused: Story = {
  beforeEach: decideAnswers(() =>
    json(
      422,
      failure("refused", "Sentinel the case has ended.", {
        refusal: { code: "case-ended", message: "Sentinel the case has ended." },
      }),
    ),
  ),
  play: async (context) => {
    await approve(context);
    const alert = await context.canvas.findByRole("alert");
    await expect(alert).toHaveTextContent("Sentinel the case has ended.");
    await expect(alert).not.toHaveTextContent("Reference");
  },
};

/** Every dry run the conflict story asked for. */
const confirmed: unknown[] = [];

/** The case changed since it was read: what changed, and the confirmation asked for again. */
export const Conflict: Story = {
  beforeEach: () => {
    confirmed.length = 0;
    return mockApi([
      [
        previews[0],
        (request, body) => {
          confirmed.push(body);
          return previews[1](request, body);
        },
      ],
      [
        /POST .*\/decide$/,
        () =>
          json(
            409,
            failure("conflict", "Sentinel the case changed since you last saw it.", {
              current: storyCase(),
              changes: ["Sentinel Sam Lee chose Approve on Budget review."],
            }),
          ),
      ],
    ]);
  },
  play: async (context) => {
    const { canvas } = context;
    await approve(context);
    const notice = await canvas.findByText("Sentinel the case changed since you last saw it.");
    await expect(notice.closest("[role=status]")).not.toBeNull();
    await expect(
      canvas.getByText("Sentinel Sam Lee chose Approve on Budget review."),
    ).toBeVisible();
    await expect(canvas.queryByText(/Reference/)).toBeNull();
    await waitFor(() => expect(confirmed.length).toBeGreaterThanOrEqual(1));
  },
};

/** A decide Draft on Budget review, as the assistant drafts it: its input holds the case's version. */
const drafted = () =>
  decideDraft(
    "0190a000-0000-7000-8000-0000000000d1",
    {
      drafted_via: "assistant",
      drafted_by: "the assistant",
      input: {
        project_id: PROJECT_ID,
        case_id: CASE_ID,
        requirement_id: "budget",
        outcome: "Approve",
        rationale: "Sentinel drafted reason.",
        expected_version: detail.case.version,
      },
      provenance: [{ field: "rationale", spans: [{ start: 0, end: 24, by: "model" }] }],
    },
    detail.case.version,
  );

/** What the drafted send posted, in order. */
const draftCalls: string[] = [];

/**
 * A drafted Approve with a reason opens its layer, so the reason sent is the one shown. Refused
 * because the case moved meanwhile: what changed, and Review again, which keeps the drafted reason,
 * the notice keeping its place. An unchanged reason is sent as the drafter's, with no update first.
 */
export const DraftConflict: Story = {
  name: "Draft conflict, reviewed again",
  args: { draft: drafted() },
  beforeEach: () => {
    draftCalls.length = 0;
    return mockApi([
      previews,
      [
        /PATCH .*\/drafts\/[^/]+$/,
        () => {
          draftCalls.push("update");
          return json(200, drafted());
        },
      ],
      [
        /POST .*\/drafts\/[^/]+\/send$/,
        () => {
          draftCalls.push("send");
          return json(
            409,
            failure("conflict", "Sentinel the case changed since the draft was made.", {
              current: storyCase(),
              changes: ["Sentinel Sam Lee added a comment."],
            }),
          );
        },
      ],
    ]);
  },
  play: async (context) => {
    const { userEvent } = context;
    await expect(context.canvas.getAllByRole("button").map((b) => b.innerText)).toEqual([
      "Approve",
      "Return",
      "Reject",
    ]);
    const box = await openLayer(context, "Approve");
    const reason = within(box).getByRole("textbox", { name: "Reason" });
    await expect(reason).toHaveValue("Sentinel drafted reason.");
    await sendFrom(box, "Approve", context);
    await within(box).findByText("Sentinel the case changed since the draft was made.");
    await expect(draftCalls).toEqual(["send"]);
    await userEvent.click(within(box).getByRole("button", { name: "Review again" }));
    await expect(
      await within(box).findByText("Reviewed again. Press Approve to send it."),
    ).toBeVisible();
    await expect(within(box).getByText("Sentinel Sam Lee added a comment.")).toBeVisible();
    await expect(within(box).queryByRole("button", { name: "Review again" })).toBeNull();
    await expect(reason).toHaveValue("Sentinel drafted reason.");
  },
};

/**
 * With a Draft open, the reader's own other Outcome refused as a conflict says so with no Review
 * again: that would put them on the Draft's Outcome, which they did not choose.
 */
export const OwnDecisionConflictBesideADraft: Story = {
  name: "Own decision's conflict beside a Draft",
  args: { draft: drafted() },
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
              changes: ["Sentinel Sam Lee added a comment."],
            }),
          ),
      ],
    ]),
  play: async (context) => {
    const { box } = await rejectWith(context, "Over budget.");
    await within(box).findByText("Sentinel the case changed since you last saw it.");
    await expect(within(box).queryByRole("button", { name: "Review again" })).toBeNull();
  },
};

/** The session ended: a sign-in beside the control, and the reason kept to send again. */
export const SessionEnded: Story = {
  name: "Session ended",
  beforeEach: decideAnswers(() => json(401, failure("not_signed_in", "Sign in to continue."))),
  play: async (context) => {
    const { box, reason } = await rejectWith(context, "Looks wrong.");
    const alert = await within(box).findByRole("alert");
    await expect(alert).toHaveTextContent("Your session ended. Sign in again, then try again.");
    await expect(within(box).getByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "target",
      "_blank",
    );
    await expect(reason).toHaveValue("Looks wrong.");
  },
};

/** Offline, every Outcome is disabled and the reason is said once. */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ canvas }) => {
    await expect(canvas.getAllByText("You are offline. Changes need a connection.")).toHaveLength(
      1,
    );
    const approve = canvas.getByRole("button", { name: "Approve" });
    await expect(approve).toHaveAttribute("aria-disabled", "true");
    for (const name of ["Approve", "Return", "Reject"])
      await expect(canvas.getByRole("button", { name })).toHaveAccessibleDescription(
        /You are offline\. Changes need a connection\./,
      );
  },
};

/**
 * Shown by My work moving on by itself, Approve takes no pointer press until the pointer has moved
 * over it: a press aimed at the case before decides nothing here. A move, then a press, sends.
 */
export const ArrivedByAutoAdvance: Story = {
  name: "Arrived by auto-advance",
  args: { arrived: true },
  beforeEach: () => commandApi(previews[1], () => json(200, commandResult(detail)))(),
  play: async ({ canvas }) => {
    const button = await canvas.findByRole("button", { name: "Approve" });
    await canvas.findByText("Sentinel confirm Approve.");
    // A press with no move, as a double press lands.
    const press = () => {
      for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"])
        button.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse" }));
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    };
    press();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect(posted).toEqual([]);
    // It says why, under the row (review S9).
    await expect(
      await canvas.findByText(/^Case \d+ is new here\. Press Approve again to decide it\.$/),
    ).toBeVisible();
    // A move from where the pointer stood as the case arrived.
    const { x, y } = button.getBoundingClientRect();
    button.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        pointerType: "mouse",
        clientX: x + 5,
        clientY: y + 5,
      }),
    );
    press();
    await waitFor(() => expect(posted).toHaveLength(1));
  },
};

// A submission a Check holds (A).

const stale = "Sentinel this changed after it was checked.";
const quoteSigned = { ...vendorNamed, id: "quote-signed", name: "Quote signed" };
const submission = {
  requirement: requirement({
    id: "documents",
    name: "Quote",
    kind: "submission",
    outcomes: [{ name: "Submit", effect: "satisfies", rationaleRequired: false }],
  }),
  detail: storyCase({
    evaluation: {
      actions: [{ command: "decide", requirementId: "documents", outcomes: ["Submit"] }],
    },
  }),
};
/**
 * The first submit is held by the quote's Check; the dry run, which waits to be released when
 * `slow`, confirms the reasons it carries.
 */
const heldThenDecided = (slow = false) => {
  const confirm = (_request: Request, body: Record<string, unknown>) =>
    json(
      200,
      preview(
        body.check_overrides
          ? "Sentinel this submits past Quote signed."
          : "Sentinel confirm Submit.",
        ["Sentinel this opens Budget review."],
      ),
    );
  return commandApi(slow ? held(confirm) : confirm, () =>
    posted.length === 1
      ? json(
          422,
          failure("refused", "Sentinel this cannot be submitted yet.", {
            refusal: { code: "check-held", message: "Sentinel this cannot be submitted yet." },
            checks: [heldCheck(1, quoteSigned)],
          }),
        )
      : json(200, commandResult(storyCase())),
  );
};

/** A held submission names the refusal once, then each held Check with its reasons, in place. */
export const HeldSubmission: Story = {
  name: "Held submission",
  args: submission,
  beforeEach: heldThenDecided(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Submit" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Sentinel this cannot be submitted yet.",
    );
    const group = canvas.getByRole("group", { name: "Quote signed" });
    await expect(group).toHaveTextContent("Sentinel Quote signed holds this.");
    await expect(canvas.getAllByRole("radio")).toHaveLength(3);
    await expect(canvas.getByRole("textbox", { name: "More about the reason" })).toBeVisible();
  },
};

/** A Return's ask still to do holds the resubmission as a Check does, named by its sentence alone. */
export const HeldAsk: Story = {
  name: "Held ask",
  args: submission,
  beforeEach: commandApi(
    () => json(200, preview("Sentinel confirm Submit.")),
    () =>
      json(
        422,
        failure("refused", "Sentinel this cannot be submitted yet.", {
          refusal: { code: "check-held", message: "Sentinel this cannot be submitted yet." },
          checks: [
            {
              ...heldCheck(2, quoteSigned),
              check_name: "Sentinel the ask's own words.",
              ask_id: "1",
              sentence: "Sentinel still to do: replace the quote.",
            },
          ],
        }),
      ),
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Submit" }));
    const group = await canvas.findByRole("group", {
      name: "Sentinel still to do: replace the quote.",
    });
    await expect(canvas.getAllByText("Sentinel still to do: replace the quote.")).toHaveLength(1);
    await expect(group).not.toHaveTextContent("Sentinel the ask's own words.");
    await expect(group).toHaveTextContent("Sentinel fix this or give a reason.");
  },
};

/** With a reason, the submission confirms by showing, and is sent with the reason once it shows. */
export const OverrideConfirmation: Story = {
  name: "Override confirmation",
  args: { ...submission, onDecided: fn() },
  beforeEach: () => heldThenDecided(true)(),
  play: async ({ canvas, userEvent, args }) => {
    const submit = await canvas.findByRole("button", { name: "Submit" });
    await userEvent.click(submit);
    await userEvent.click(await canvas.findByRole("radio", { name: "Fixing it later" }));
    await userEvent.type(canvas.getByRole("textbox", { name: "More about the reason" }), "Soon.");
    // The reasons change what it confirms, so its dry run is asked again; until it answers the
    // button reads "Checking…" and a press sends nothing.
    await waitFor(() => expect(asked.some((body) => body.check_overrides)).toBe(true));
    await userEvent.click(canvas.getByRole("button", { name: "Checking…" }));
    await expect(posted).toHaveLength(1);
    release();
    await expect(await canvas.findByText("Sentinel this submits past Quote signed.")).toBeVisible();
    const ready = canvas.getByRole("button", { name: "Submit" });
    await expect(ready).toHaveAccessibleDescription(/Sentinel this submits past Quote signed\./);
    await expect(posted).toHaveLength(1);
    await userEvent.click(ready);
    await waitFor(() => expect(args.onDecided).toHaveBeenCalled());
    await expect(posted[1]).toMatchObject({
      outcome: "Submit",
      check_overrides: [
        { check_run_id: checkRun(1, quoteSigned).id, reason_kind: "fix_later", reason: "Soon." },
      ],
    });
  },
};

/**
 * A Return on a held submission carries no reasons, so it is sent at once; a stale submit says so
 * once and drops the reasons, so the next press submits.
 */
export const HeldThenStale: Story = {
  name: "Held, then stale",
  args: {
    requirement: requirement({
      id: "documents",
      name: "Quote",
      kind: "submission",
      outcomes: [
        { name: "Submit", effect: "satisfies", rationaleRequired: false },
        { name: "Return", effect: "returns", rationaleRequired: false },
      ],
    }),
    detail: storyCase({
      evaluation: {
        actions: [
          { command: "decide", requirementId: "documents", outcomes: ["Submit", "Return"] },
        ],
      },
    }),
  },
  beforeEach: () =>
    commandApi(
      (_request, body) =>
        json(200, preview(body.check_overrides ? "Sentinel past the check." : "Sentinel plain.")),
      (_request, body) =>
        body.outcome === "Return" || posted.filter((b) => b.outcome === "Submit").length > 2
          ? json(200, commandResult(storyCase()))
          : body.check_overrides
            ? json(
                422,
                failure("refused", stale, { refusal: { code: "check-stale", message: stale } }),
              )
            : json(
                422,
                failure("refused", "Sentinel this cannot be submitted yet.", {
                  refusal: {
                    code: "check-held",
                    message: "Sentinel this cannot be submitted yet.",
                  },
                  checks: [heldCheck(1, quoteSigned)],
                }),
              ),
    )(),
  play: async ({ canvas, userEvent }) => {
    const submit = await canvas.findByRole("button", { name: "Submit" });
    await userEvent.click(submit);
    await userEvent.click(await canvas.findByRole("radio", { name: "Fixing it later" }));
    await userEvent.click(canvas.getByRole("button", { name: "Return" }));
    await waitFor(() => expect(posted).toHaveLength(2));
    await expect(posted[1]).not.toHaveProperty("check_overrides");
    await userEvent.hover(submit);
    await canvas.findByText("Sentinel past the check.");
    await userEvent.click(submit);
    await expect(await canvas.findByText(stale)).toBeVisible();
    await expect(canvas.getAllByText(stale)).toHaveLength(1);
    await expect(canvas.queryByRole("group", { name: "Quote signed" })).toBeNull();
    await userEvent.click(submit);
    await waitFor(() => expect(posted).toHaveLength(4));
    await expect(posted[3]).not.toHaveProperty("check_overrides");
  },
};

/** A reason begun on another device, kept unsent on the server: the layer opens with it. */
export const ReasonKept: Story = {
  name: "Reason kept",
  parameters: {
    queries: [
      ...caseQueries(),
      [
        unsentList({ case_id: detail.case.id }).queryKey,
        {
          items: [
            {
              case_id: detail.case.id,
              record_id: null,
              place: "reason:budget",
              body: "The quote is from last year.",
              updated_at: "2026-10-11T12:00:00.000Z",
            },
          ],
        },
      ],
    ],
  },
  play: async (context) => {
    const box = await openLayer(context, "Return");
    await waitFor(() =>
      expect(within(box).getByRole("textbox", { name: "Reason" })).toHaveValue(
        "The quote is from last year.",
      ),
    );
  },
};

/** A reason is kept a second after typing stops, for the reader alone, at its requirement. */
export const ReasonKeptAsTyped: Story = {
  name: "Reason kept as typed",
  play: async (context) => {
    const box = await openLayer(context, "Reject");
    await context.userEvent.type(
      within(box).getByRole("textbox", { name: "Reason" }),
      "Over budget",
    );
    await waitFor(
      () =>
        expect(unsentSaved.at(-1)).toMatchObject({
          case_id: detail.case.id,
          place: "reason:budget",
          body: "Over budget",
        }),
      { timeout: 3000 },
    );
  },
};
