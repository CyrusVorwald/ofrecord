import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor } from "storybook/test";
import { failure, json } from "@/testing/fixtures";
import {
  caseQueries,
  mockApi,
  never,
  offline,
  preview,
  previews,
  requirement,
  requirementOf,
  storyCase,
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
    await userEvent.tab();
    await expect(await canvas.findByText("Sentinel confirm Return.")).toBeVisible();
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

/** Every dry run and every decision sent, by body. */
const asked: Record<string, unknown>[] = [];
const posted: Record<string, unknown>[] = [];
let release = () => {};

/**
 * A review or approval (tier 4) is never sent unseen: a press on Approve before its confirmation
 * shows, or Enter on Reject before its own returns, sends nothing; once each shows, a press sends.
 */
export const DecideAsksFirst: Story = {
  name: "Decide asks first",
  beforeEach: () => {
    asked.length = 0;
    posted.length = 0;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return mockApi([
      [
        previews[0],
        async (request, body) => {
          asked.push(body);
          await gate;
          return previews[1](request, body);
        },
      ],
      [
        /POST .*\/decide$/,
        (_request, body) => {
          posted.push(body);
          return never();
        },
      ],
    ]);
  },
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
  beforeEach: () => {
    const online = offline();
    const restore = mockApi([previews]);
    return () => {
      online();
      restore();
    };
  },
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
