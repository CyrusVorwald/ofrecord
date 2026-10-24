import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor } from "storybook/test";
import { unsentList } from "@/lib/unsent";
import { commandResult, failure, json } from "@/testing/fixtures";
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
  never,
  offline,
  PROJECT_ID,
  people,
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
  decorators: [
    (Story) => (
      <div className="max-w-md p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof DecisionPanel>;
export default meta;
type Story = StoryObj<typeof meta>;

const decideAnswers = (answer: () => Response | Promise<Response>) => () =>
  mockApi([previews, [/POST .*\/decide$/, answer]]);
/** Presses Approve once its confirmation shows, as a judgement is sent. */
const approve = async ({ canvas, userEvent }: Parameters<NonNullable<Story["play"]>>[0]) => {
  await canvas.findByText("Sentinel confirm Approve.");
  await userEvent.click(canvas.getByRole("button", { name: "Approve" }));
};

/** The satisfying Outcome first and alone, its confirmation under it before the press. */
export const Ready: Story = {
  play: async ({ canvas }) => {
    const buttons = canvas.getAllByRole("button");
    await expect(buttons.map((b) => b.textContent)).toEqual(["Approve", "Return", "Reject"]);
    await expect(await canvas.findByText("Sentinel confirm Approve.")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Approve" })).toHaveAccessibleDescription(
      "Sentinel confirm Approve.",
    );
    await expect(canvas.getByRole("textbox", { name: "Reason" })).toHaveAccessibleDescription(
      "Sentinel Budget review reason help.",
    );
    await expect(canvas.getByRole("button", { name: "Reject" })).toHaveAccessibleDescription(
      /Sentinel Budget review reason help\./,
    );
    // The confirmation is tied to its button, not announced.
    await expect(canvas.getByText("Sentinel confirm Approve.").closest("[aria-live]")).toBeNull();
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
      await expect(canvas.getByRole("button", { name })).toHaveAttribute("aria-disabled", "false");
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
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText("Decide for Sam Lee")).toBeVisible();
    await expect(canvas.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Approve",
      "Return",
    ]);
    await approve({ canvas, userEvent } as Parameters<NonNullable<Story["play"]>>[0]);
    await waitFor(() => expect(posted).toHaveLength(1));
    await expect(asked[0]).toMatchObject({ on_behalf_of: people.sam.id });
    await expect(posted[0]).toMatchObject({ outcome: "Approve", on_behalf_of: people.sam.id });
  },
};

/** Another Outcome's confirmation once the pointer rests on it or it gains focus, for the reason then. */
export const AnotherOutcomeConfirmed: Story = {
  name: "Another outcome confirmed",
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(canvas.getByRole("textbox", { name: "Reason" }), "Over budget.");
    await userEvent.hover(canvas.getByRole("button", { name: "Reject" }));
    await expect(await canvas.findByText("Sentinel confirm Reject.")).toBeVisible();
    // A reason changed since is not the one confirmed, so the line clears.
    await userEvent.type(canvas.getByRole("textbox", { name: "Reason" }), " Again.");
    await expect(canvas.queryByText("Sentinel confirm Reject.")).toBeNull();
    // Tab goes to Approve, the first in the row, and 2 to Return.
    await userEvent.tab();
    await userEvent.keyboard("2");
    await expect(canvas.getByRole("button", { name: "Return" })).toHaveFocus();
    await expect(await canvas.findByText("Sentinel confirm Return.")).toBeVisible();
    // Approve's stays its description, out of sight while Return's takes the line.
    await expect(canvas.getByText("Sentinel confirm Approve.").closest(".sr-only")).not.toBeNull();
  },
};

/** A submission is not a judgement: what it changes, when it changes anything. */
export const ASubmission: Story = {
  name: "A submission",
  args: {
    requirement: requirement({
      id: "documents",
      name: "Quote and justification",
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
    const [reason, button] = [
      canvas.getByRole("textbox", { name: "Reason" }),
      canvas.getByRole("button", { name: "Submit" }),
    ];
    await expect(
      reason.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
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
 * A review or approval (tier 4) is never sent unseen: a press on Approve before its confirmation
 * shows, or Enter on Reject before its own returns, sends nothing; once each shows, a press sends.
 */
export const DecideAsksFirst: Story = {
  name: "Decide asks first",
  beforeEach: () => commandApi(held(previews[1]))(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Approve" }));
    await userEvent.type(canvas.getByRole("textbox", { name: "Reason" }), "Over budget.");
    canvas.getByRole("button", { name: "Reject" }).focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(asked.map((body) => body.outcome)).toEqual(["Approve", "Reject"]));
    await expect(posted).toEqual([]);
    release();
    await expect(await canvas.findByText("Sentinel confirm Reject.")).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(posted).toHaveLength(1));
    await expect(posted[0]).toMatchObject({ outcome: "Reject", rationale: "Over budget." });
  },
};

/**
 * A quick press before the confirmation arrived sends nothing, and once it shows says so: "Press
 * Approve again to send it.", so the press is never taken for nothing (exploratory X-N1).
 */
export const PressedEarly: Story = {
  name: "Pressed before the confirmation",
  beforeEach: () => commandApi(held(previews[1]))(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Approve" }));
    await expect(canvas.queryByText(/again to send it/)).toBeNull();
    release();
    await expect(await canvas.findByText(/Press Approve again to send it\./)).toBeVisible();
    await expect(posted).toEqual([]);
    await userEvent.click(canvas.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(posted).toHaveLength(1));
    await expect(canvas.queryByText(/again to send it/)).toBeNull();
  },
};

/**
 * A missing reason comes back at the field, marked invalid, with the text kept, and is said there
 * once; typing a reason clears the mark.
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
    return mockApi([
      [
        /\?dry_run=true$/,
        (request, body) => (body.outcome === "Reject" ? refused() : previews[1](request, body)),
      ],
      [/POST .*\/decide$/, refused],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    const reason = canvas.getByRole("textbox", { name: "Reason" });
    await userEvent.type(reason, "   ");
    const reject = canvas.getByRole("button", { name: "Reject" });
    reject.focus();
    await expect(await canvas.findByText("Sentinel Reject needs a reason.")).toBeVisible();
    await userEvent.click(reject);
    await waitFor(() => expect(reason).toHaveAttribute("aria-invalid", "true"));
    await expect(reason).toHaveAccessibleDescription(/Sentinel Reject needs a reason\./);
    await expect(reason).toHaveValue("   ");
    await expect(canvas.getAllByText(/Sentinel Reject needs a reason\./)).toHaveLength(1);
    await userEvent.type(reason, "x");
    await expect(reason).not.toHaveAttribute("aria-invalid", "true");
    await expect(reason).not.toHaveAccessibleDescription(/Sentinel Reject needs a reason\./);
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
 * An Outcome that sets a condition has the Condition field under the reason, described by the hint
 * of the one intended; its text goes with such an Outcome alone, and a missing one comes back at
 * the field, announced.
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
  play: async ({ canvas, userEvent }) => {
    const field = canvas.getByRole("textbox", { name: "Condition" });
    await expect(field).toHaveAccessibleDescription("Sentinel name what the vendor must send.");
    const press = async (outcome: string) => {
      const button = canvas.getByRole("button", { name: outcome });
      button.focus();
      await canvas.findByText(`Sentinel confirm ${outcome}.`);
      await userEvent.click(button);
    };
    await press("Approve with conditions");
    await waitFor(() => expect(field).toHaveAttribute("aria-invalid", "true"));
    await expect(canvas.getByRole("alert")).toHaveTextContent("Sentinel a condition is needed.");
    await expect(canvas.getAllByText(/Sentinel a condition is needed\./)).toHaveLength(1);
    await userEvent.type(field, "Provide the insurance certificate");
    await expect(field).not.toHaveAttribute("aria-invalid", "true");
    // The second Outcome's hint describes the field once it is intended, and its text goes with it.
    await press("Approve until closed");
    await expect(field).toHaveAccessibleDescription("Sentinel name what must come before closing.");
    await waitFor(() => expect(posted).toHaveLength(2));
    await expect(posted[1]).toMatchObject({
      outcome: "Approve until closed",
      condition_text: "Provide the insurance certificate",
    });
    // The text goes with those Outcomes alone.
    await expect(asked.filter((b) => b.outcome === "Approve").every((b) => !b.condition_text)).toBe(
      true,
    );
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
  play: async ({ canvas, userEvent }) => {
    await canvas.findByText("Sentinel confirm Approve.");
    await expect(confirmed).toHaveLength(1);
    const reason = canvas.getByRole("textbox", { name: "Reason" });
    await userEvent.type(reason, "Within budget.");
    await userEvent.click(canvas.getByRole("button", { name: "Approve" }));
    const notice = await canvas.findByText("Sentinel the case changed since you last saw it.");
    await expect(notice.closest("[role=status]")).not.toBeNull();
    await expect(
      canvas.getByText("Sentinel Sam Lee chose Approve on Budget review."),
    ).toBeVisible();
    await expect(canvas.queryByText(/Reference/)).toBeNull();
    await expect(reason).toHaveValue("Within budget.");
    await waitFor(() => expect(confirmed).toHaveLength(2));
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
 * The drafted Outcome refused because the case moved meanwhile: what changed, and Review again,
 * which keeps the drafted reason and puts focus on Approve, the notice keeping its place. An
 * unchanged reason is sent as the drafter's, with no update first.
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
  play: async ({ canvas, userEvent }) => {
    const reason = canvas.getByRole("textbox", { name: "Reason" });
    await expect(reason).toHaveValue("Sentinel drafted reason.");
    await approve({ canvas, userEvent } as Parameters<typeof approve>[0]);
    await canvas.findByText("Sentinel the case changed since the draft was made.");
    await expect(draftCalls).toEqual(["send"]);
    const again = canvas.getByRole("button", { name: "Review again" });
    await userEvent.click(again);
    await expect(
      await canvas.findByText("Reviewed again. Press Approve to send it."),
    ).toBeVisible();
    await expect(canvas.getByText("Sentinel Sam Lee added a comment.")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Review again" })).toBeNull();
    await waitFor(() => expect(canvas.getByRole("button", { name: "Approve" })).toHaveFocus());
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
  play: async ({ canvas, userEvent }) => {
    const reason = canvas.getByRole("textbox", { name: "Reason" });
    await userEvent.clear(reason);
    await userEvent.type(reason, "Over budget.");
    const reject = canvas.getByRole("button", { name: "Reject" });
    // Its confirmation shows on intent, before the press sends it.
    await userEvent.hover(reject);
    await canvas.findByText("Sentinel confirm Reject.");
    await userEvent.click(reject);
    await canvas.findByText("Sentinel the case changed since you last saw it.");
    await expect(canvas.queryByRole("button", { name: "Review again" })).toBeNull();
  },
};

/** The session ended: a sign-in beside the control, and the reason kept to send again. */
export const SessionEnded: Story = {
  name: "Session ended",
  beforeEach: decideAnswers(() => json(401, failure("not_signed_in", "Sign in to continue."))),
  play: async (context) => {
    const { canvas, userEvent } = context;
    const reason = canvas.getByRole("textbox", { name: "Reason" });
    await userEvent.type(reason, "Looks right.");
    await approve(context);
    const alert = await canvas.findByRole("alert");
    await expect(alert).toHaveTextContent("Your session ended. Sign in again, then try again.");
    await expect(canvas.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "target",
      "_blank",
    );
    await expect(reason).toHaveValue("Looks right.");
  },
};

/** Offline, every Outcome is disabled and the reason is said once. */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ canvas }) => {
    await expect(canvas.getAllByText("You are offline. Changes need a connection.")).toHaveLength(
      1,
    );
    for (const name of ["Approve", "Return", "Reject"]) {
      const button = canvas.getByRole("button", { name });
      await expect(button).toHaveAttribute("aria-disabled", "true");
      await expect(button).toHaveAccessibleDescription(
        /You are offline\. Changes need a connection\./,
      );
    }
  },
};

// A submission a Check holds (A).

const stale = "Sentinel this changed after it was checked.";
const quoteSigned = { ...vendorNamed, id: "quote-signed", name: "Quote signed" };
const submission = {
  requirement: requirement({
    id: "documents",
    name: "Quote and justification",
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
    // The press asks for the confirmation with the reason, and sends nothing.
    await userEvent.click(submit);
    await waitFor(() => expect(asked.some((body) => body.check_overrides)).toBe(true));
    await expect(posted).toHaveLength(1);
    release();
    await expect(await canvas.findByText("Sentinel this submits past Quote signed.")).toBeVisible();
    await expect(submit).toHaveAccessibleDescription(/Sentinel this submits past Quote signed\./);
    await expect(posted).toHaveLength(1);
    await userEvent.click(submit);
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
      name: "Quote and justification",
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

/** A reason begun on another device, kept unsent on the server: the field opens with it. */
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
  play: async ({ canvas }) => {
    await waitFor(() =>
      expect(canvas.getByRole("textbox", { name: "Reason" })).toHaveValue(
        "The quote is from last year.",
      ),
    );
  },
};

/** A reason is kept a second after typing stops, for the reader alone, at its requirement. */
export const ReasonKeptAsTyped: Story = {
  name: "Reason kept as typed",
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(canvas.getByRole("textbox", { name: "Reason" }), "Over budget");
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
