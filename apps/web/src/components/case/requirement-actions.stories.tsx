import type { Action, CaseDetail } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { type AnyRouter, useRouter, useSearch } from "@tanstack/react-router";
import type { ComponentProps } from "react";
import { expect, screen, waitFor, within } from "storybook/test";
import type { CaseSearch } from "@/lib/case";
import { commandResult, failure, json } from "@/testing/fixtures";
import {
  asked,
  assignmentRow,
  caseQueries,
  commandApi,
  held,
  offline,
  people,
  posted,
  preview,
  release,
  requirementOf,
  storyCase,
} from "@/testing/stories";
import { RequirementDetail } from "./requirement-detail";

/** The requirement as the case page shows it, with the form its search opens. */
function Detail(props: Omit<ComponentProps<typeof RequirementDetail>, "act">) {
  const { act }: CaseSearch = useSearch({ strict: false });
  return <RequirementDetail {...props} act={act} />;
}

const route = (command: string): Action => ({ command, requirementId: "budget" });
const all = [
  route("reassign"),
  route("waive-requirement"),
  route("reopen-requirement"),
  route("remove-requirement"),
];
/** The story case with only `actions` offered, so its decision stays out of the way. */
const offering = (actions: Action[]) => storyCase({ evaluation: { actions } });
const detail = offering(all);

type Handler = (request: Request, body: Record<string, unknown>) => Response | Promise<Response>;
/** A refusal as the server words it, in a sentinel. */
const refusal = (code: string, message: string) =>
  json(422, failure("refused", message, { refusal: { code, message } }));

/** A dry run confirms its reason, or for reassign whom it asks, in a sentinel; no one is refused. */
const confirms: Handler = (request, body) => {
  if (!request.url.includes("/reassign?"))
    return json(200, preview(`Sentinel confirm ${String(body.reason)}.`));
  const ids = body.assignee_actor_ids as string[] | null;
  if (ids?.length === 0) return refusal("reassign-no-one", "Sentinel Budget review asks someone.");
  return json(
    200,
    preview(
      ids
        ? `Sentinel reassigning to ${ids.length} people.`
        : "Sentinel reassigning to whoever the process asks.",
    ),
  );
};
/** Answers each dry run with `previewed` and each command with `answer`, recording both. */
const api = (answer?: () => Response | Promise<Response>, previewed: Handler = confirms) =>
  commandApi(previewed, answer);
/** Answers each dry run with `confirms`, the first `count` of them only once `release` is called. */
const holding = (count: number) => () => commandApi(held(confirms, count))();

const meta = {
  title: "Case/Requirement actions",
  component: Detail,
  parameters: { queries: caseQueries(), url: "/?requirement=budget" },
  args: { detail, requirement: requirementOf(detail, "budget") },
  beforeEach: api(),
  decorators: [
    (Story) => (
      <div className="max-w-md p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Detail>;
export default meta;
type Story = StoryObj<typeof meta>;

const menu = () => screen.getByRole("button", { name: "Actions for Budget review" });
const waiving = { parameters: { url: "/?requirement=budget&act=waive" } };
const reassigning = { parameters: { url: "/?requirement=budget&act=reassign" } };

/** Every command offered, Remove last below a separator; an item opens its form with focus in it. */
export const AllFour: Story = {
  name: "All four",
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(menu());
    const items = await screen.findAllByRole("menuitem");
    await expect(items.map((i) => i.textContent)).toEqual([
      "Reassign",
      "Waive",
      "Reopen",
      "Remove",
    ]);
    const separator = screen.getByRole("separator");
    await expect(
      separator.compareDocumentPosition(screen.getByRole("menuitem", { name: "Remove" })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("menuitem", { name: "Waive" }));
    const reason = await canvas.findByRole("textbox", { name: "Reason" });
    await waitFor(() => expect(reason).toHaveFocus());
    await expect(canvas.getByRole("group", { name: "Waive" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.queryByRole("group", { name: "Waive" })).toBeNull());
    await waitFor(() => expect(menu()).toHaveFocus());
  },
};

/** One who may only reassign, as the person asked, sees only Reassign. */
export const OnlyReassign: Story = {
  name: "Only reassign",
  args: { detail: offering([route("reassign")]) },
  play: async ({ userEvent }) => {
    await userEvent.click(menu());
    const items = await screen.findAllByRole("menuitem");
    await expect(items.map((i) => i.textContent)).toEqual(["Reassign"]);
  },
};

/** Nothing offered, no control and no sentence about its absence; a link to a form opens none. */
export const NoMenu: Story = {
  name: "No menu",
  ...waiving,
  args: { detail: storyCase(), requirement: requirementOf(storyCase(), "budget") },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("button", { name: /^Actions for/ })).toBeNull();
    await expect(canvas.queryByRole("group", { name: "Waive" })).toBeNull();
  },
};

/** The reason first, then the act and Cancel; nothing is asked until the act is approached. */
const reasonForm = (act: "waive" | "override" | "reopen" | "remove", label: string): Story => ({
  parameters: { url: `/?requirement=budget&act=${act}` },
  play: async ({ canvas, userEvent }) => {
    const form = canvas.getByRole("group", { name: label });
    await expect(
      within(form)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual([label, "Cancel"]);
    const reason = within(form).getByRole("textbox", { name: "Reason" });
    await expect(reason).toHaveAttribute("aria-required", "true");
    await userEvent.type(reason, "Sentinel reason");
    await expect(asked).toEqual([]);
    const button = canvas.getByRole("button", { name: label });
    await userEvent.hover(button);
    await waitFor(() =>
      expect(button).toHaveAccessibleDescription("Sentinel confirm Sentinel reason."),
    );
  },
});

/** The router the story renders in, so its play can go Back. */
let shown: AnyRouter | undefined;

/** Back closes a form opened from the menu, and focus returns to the menu, as Cancel's does. */
export const BackClosesTheForm: Story = {
  name: "Back closes the form",
  decorators: [
    (Story) => {
      shown = useRouter();
      return <Story />;
    },
  ],
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(menu());
    await userEvent.click(await screen.findByRole("menuitem", { name: "Waive" }));
    const form = await canvas.findByRole("group", { name: "Waive" });
    await waitFor(() =>
      expect(within(form).getByRole("textbox", { name: "Reason" })).toHaveFocus(),
    );
    shown?.history.back();
    await waitFor(() => expect(canvas.queryByRole("group", { name: "Waive" })).toBeNull());
    await waitFor(() => expect(menu()).toHaveFocus());
  },
};

export const WaiveOpen: Story = { name: "Waive open", ...reasonForm("waive", "Waive") };
export const ReopenOpen: Story = { name: "Reopen open", ...reasonForm("reopen", "Reopen") };
/** Removing is destructive, and its button says so. */
export const RemoveOpen: Story = { name: "Remove open", ...reasonForm("remove", "Remove") };

const vetoed = offering([route("override-veto"), route("reopen-requirement")]);
/** A vetoed requirement offers Override veto and Reopen to a person who holds project.override. */
export const VetoedMenu: Story = {
  name: "Vetoed menu",
  args: { detail: vetoed },
  play: async ({ userEvent }) => {
    await userEvent.click(menu());
    const items = await screen.findAllByRole("menuitem");
    await expect(items.map((i) => i.textContent)).toEqual(["Override veto", "Reopen"]);
  },
};
export const OverrideVetoOpen: Story = {
  name: "Override veto open",
  args: { detail: vetoed },
  ...reasonForm("override", "Override veto"),
};
/** One dry run per intent: a reason changed after it waits for the next, and no keystroke asks. */
export const ConfirmedAfterIntent: Story = {
  name: "Confirmed after intent",
  ...waiving,
  play: async ({ canvas, userEvent }) => {
    const reason = canvas.getByRole("textbox", { name: "Reason" });
    await userEvent.type(reason, "Covered by annual budget");
    const waive = canvas.getByRole("button", { name: "Waive" });
    await userEvent.hover(waive);
    const line = "Sentinel confirm Covered by annual budget.";
    await expect(await canvas.findByText(line)).toBeVisible();
    await expect(waive).toHaveAccessibleDescription(line);
    await userEvent.type(reason, " and more");
    await expect(canvas.queryByText(line)).toBeNull();
    await expect(asked).toHaveLength(1);
  },
};

/** A blank reason asks for nothing, so no line shows. */
export const BlankReasonIntent: Story = {
  name: "Blank reason intent",
  ...waiving,
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(canvas.getByRole("textbox", { name: "Reason" }), "   ");
    const waive = canvas.getByRole("button", { name: "Waive" });
    await userEvent.hover(waive);
    await userEvent.click(canvas.getByRole("textbox", { name: "Reason" }));
    await userEvent.tab();
    await expect(waive).toHaveFocus();
    await expect(asked).toEqual([]);
    await expect(waive).toHaveAccessibleDescription("");
  },
};

/** A first answer that arrives late never shows over the confirmation of the reason as it now is. */
export const LateFirstPreview: Story = {
  name: "Late first preview",
  ...waiving,
  beforeEach: holding(1),
  play: async ({ canvas, userEvent }) => {
    const reason = canvas.getByRole("textbox", { name: "Reason" });
    const waive = canvas.getByRole("button", { name: "Waive" });
    await userEvent.type(reason, "First");
    await userEvent.hover(waive);
    await userEvent.unhover(waive);
    await userEvent.type(reason, " second");
    await userEvent.hover(waive);
    await expect(await canvas.findByText("Sentinel confirm First second.")).toBeVisible();
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect(canvas.queryByText("Sentinel confirm First.")).toBeNull();
    await expect(waive).toHaveAccessibleDescription("Sentinel confirm First second.");
  },
};

/**
 * A waiver (tier 4) is never sent unseen: a press before its confirmation shows asks for it, and
 * only a press while it shows sends, with the case's version.
 */
export const WaiveAsksFirst: Story = {
  name: "Waive asks first",
  ...waiving,
  beforeEach: holding(Number.POSITIVE_INFINITY),
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(canvas.getByRole("textbox", { name: "Reason" }), "Covered");
    const waive = canvas.getByRole("button", { name: "Waive" });
    await userEvent.click(waive);
    await waitFor(() => expect(asked).toHaveLength(1));
    await expect(posted).toEqual([]);
    release();
    await expect(await canvas.findByText("Sentinel confirm Covered.")).toBeVisible();
    await userEvent.click(waive);
    await waitFor(() => expect(posted).toHaveLength(1));
    await expect(posted[0]).toMatchObject({ reason: "Covered", expected_version: 7 });
  },
};

/** Sends `label`'s command on its press, and checks the body it sent. */
const sent = (act: "reopen" | "remove", label: string, versioned: boolean): Story => ({
  parameters: { url: `/?requirement=budget&act=${act}` },
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(canvas.getByRole("textbox", { name: "Reason" }), "Sentinel reason");
    await userEvent.click(canvas.getByRole("button", { name: label }));
    await waitFor(() => expect(posted).toHaveLength(1));
    await expect(posted[0]).toMatchObject({ requirement_id: "budget", reason: "Sentinel reason" });
    await expect("expected_version" in (posted[0] ?? {})).toBe(versioned);
  },
});
/** Reopening undoes an outcome, so it names the version the page showed; it sends on its press. */
export const ReopenSent: Story = { name: "Reopen sent", ...sent("reopen", "Reopen", true) };
/** Removing names no version, so other work on the case does not conflict with it. */
export const RemoveSent: Story = { name: "Remove sent", ...sent("remove", "Remove", false) };

/** Writes a reason and waits on the waiver's confirmation, then presses Waive. */
const waive = async ({ canvas, userEvent }: Parameters<NonNullable<Story["play"]>>[0]) => {
  await userEvent.type(canvas.getByRole("textbox", { name: "Reason" }), "Covered by annual budget");
  const button = canvas.getByRole("button", { name: "Waive" });
  await userEvent.hover(button);
  await waitFor(() => expect(button).not.toHaveAccessibleDescription(""));
  await userEvent.click(button);
};

/** At once: "Sending", busy, disabled, and announced. */
export const Pending: Story = {
  ...waiving,
  play: async (context) => {
    await waive(context);
    const sending = context.canvas.getByRole("button", { name: "Sending" });
    await expect(sending).toHaveAttribute("aria-busy", "true");
    await expect(sending).toHaveAttribute("aria-disabled", "true");
    await expect(context.canvas.getAllByRole("status").at(-1)).toHaveTextContent("Sending");
  },
};

/** Once applied, the form closes, the new explanation is announced, and focus is on the name. */
export const Waived: Story = {
  ...waiving,
  beforeEach: api(() => {
    const after: CaseDetail = offering(all);
    after.evaluation.requirements = after.evaluation.requirements.map((r) =>
      r.id === "budget" ? { ...r, status: "waived", explanation: "Sentinel waived." } : r,
    );
    return json(200, commandResult(after));
  }),
  play: async (context) => {
    await waive(context);
    const { canvas } = context;
    const heading = canvas.getByRole("heading", { level: 2, name: "Budget review" });
    await waitFor(() => expect(heading).toHaveFocus());
    await expect(canvas.queryByRole("group", { name: "Waive" })).toBeNull();
    await expect(canvas.getAllByRole("status").at(0)).toHaveTextContent("Sentinel waived.");
    await expect(posted[0]).toMatchObject({
      reason: "Covered by annual budget",
      expected_version: 7,
    });
  },
};

/** The engine's refusal, as written, without a reference: there is nothing to report. */
export const Refused: Story = {
  ...waiving,
  beforeEach: api(() => refusal("waive-blocked", "Sentinel Budget review waits on the documents.")),
  play: async (context) => {
    await waive(context);
    const alert = await context.canvas.findByRole("alert");
    await expect(alert).toHaveTextContent("Sentinel Budget review waits on the documents.");
    await expect(alert).not.toHaveTextContent("Reference");
  },
};

/** A refusal the confirmation's line already says is not said again under the act. */
export const RefusedTwice: Story = {
  name: "Refused twice",
  ...waiving,
  beforeEach: api(
    () => refusal("waive-blocked", "Sentinel Budget review waits on the documents."),
    () => refusal("waive-blocked", "Sentinel Budget review waits on the documents."),
  ),
  play: async (context) => {
    await waive(context);
    await waitFor(() => expect(posted).toHaveLength(1));
    await expect(
      context.canvas.getAllByText("Sentinel Budget review waits on the documents."),
    ).toHaveLength(1);
  },
};

/** A 409 answering the case as it now stands, `actions` among it. */
const conflict = (actions: Action[]) => () =>
  json(
    409,
    failure("conflict", "Sentinel the case changed since you last saw it.", {
      current: offering(actions),
      changes: ["Sentinel Sam Lee chose Approve on Budget review."],
    }),
  );
/** What changed, the reason kept to send again, and no reference. */
const conflictKept = async (context: Parameters<NonNullable<Story["play"]>>[0]) => {
  await waive(context);
  const { canvas } = context;
  const notice = await canvas.findByText("Sentinel the case changed since you last saw it.");
  await expect(notice.closest("[role=status]")).not.toBeNull();
  await expect(canvas.getByText("Sentinel Sam Lee chose Approve on Budget review.")).toBeVisible();
  await expect(canvas.queryByText(/Reference/)).toBeNull();
  await expect(canvas.getByRole("textbox", { name: "Reason" })).toHaveValue(
    "Covered by annual budget",
  );
};

/** The case changed since it was read: what changed, and the confirmation asked for again. */
export const Conflict: Story = {
  ...waiving,
  beforeEach: api(conflict(all)),
  play: async (context) => {
    await conflictKept(context);
    await waitFor(() => expect(asked).toHaveLength(2));
  },
};

/** A conflict that ends the offer keeps the form, its message, and the reason. */
export const ConflictEndsTheOffer: Story = {
  name: "Conflict ends the offer",
  ...waiving,
  beforeEach: api(conflict([route("reassign")])),
  play: async (context) => {
    await conflictKept(context);
    await expect(context.canvas.getByRole("group", { name: "Waive" })).toBeVisible();
  },
};

/**
 * A blank reason (tier 4) is never sent: the press asks for the dry run, whose 400 comes back at
 * the field, marked invalid, said once, with the text kept; editing the reason clears it.
 */
export const ReasonProblem: Story = {
  name: "Reason problem",
  ...waiving,
  beforeEach: api(undefined, () =>
    json(
      400,
      failure("invalid", "1 field needs changes.", {
        issues: [{ path: ["reason"], message: "Sentinel enter a reason." }],
      }),
    ),
  ),
  play: async ({ canvas, userEvent }) => {
    const reason = canvas.getByRole("textbox", { name: "Reason" });
    await userEvent.type(reason, "  ");
    await userEvent.click(canvas.getByRole("button", { name: "Waive" }));
    await waitFor(() => expect(reason).toHaveAttribute("aria-invalid", "true"));
    await expect(reason).toHaveAccessibleDescription("Sentinel enter a reason.");
    await expect(reason).toHaveValue("  ");
    await expect(canvas.getAllByRole("alert")).toHaveLength(1);
    await expect(posted).toEqual([]);
    await userEvent.type(reason, "Covered");
    await expect(reason).not.toHaveAttribute("aria-invalid", "true");
  },
};

/** A refusal of the command sent once its confirmation showed lands at the field and clears on edit. */
export const ReasonRefused: Story = {
  name: "Reason refused",
  ...waiving,
  beforeEach: api(() =>
    refusal("reason-required", "Sentinel a reason is required to waive Budget review."),
  ),
  play: async ({ canvas, userEvent }) => {
    const reason = canvas.getByRole("textbox", { name: "Reason" });
    await userEvent.type(reason, "Covered");
    const waive = canvas.getByRole("button", { name: "Waive" });
    await userEvent.click(waive);
    await expect(await canvas.findByText("Sentinel confirm Covered.")).toBeVisible();
    await userEvent.click(waive);
    await waitFor(() => expect(reason).toHaveAttribute("aria-invalid", "true"));
    await expect(reason).toHaveAccessibleDescription(
      "Sentinel a reason is required to waive Budget review.",
    );
    await expect(canvas.getAllByRole("alert")).toHaveLength(1);
    await userEvent.type(reason, " again");
    await expect(reason).not.toHaveAttribute("aria-invalid", "true");
  },
};

/** Offline, the act is disabled and says why. */
export const Offline: Story = {
  ...waiving,
  beforeEach: offline,
  play: async ({ canvas }) => {
    const button = canvas.getByRole("button", { name: "Waive" });
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toHaveAccessibleDescription(
      /^\s*You are offline\. Changes need a connection\.$/,
    );
  },
};

/**
 * Reassigning a pool: whoever the process asks at first, so nothing is sent until something
 * changed; these people start from those asked now, and each change is confirmed.
 */
export const ReassignOpen: Story = {
  name: "Reassign open",
  ...reassigning,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("radio", { name: "Whoever the process asks" })).toBeChecked();
    await expect(canvas.queryByRole("textbox", { name: "Reason" })).toBeNull();
    const button = canvas.getByRole("button", { name: "Reassign" });
    await expect(
      await canvas.findByText("Sentinel reassigning to whoever the process asks."),
    ).toBeVisible();
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(canvas.getByRole("radio", { name: "These people" }));
    await expect(canvas.getByRole("button", { name: `Remove ${people.ada.name}` })).toBeVisible();
    await expect(canvas.getByRole("button", { name: `Remove ${people.sam.name}` })).toBeVisible();
    await expect(canvas.getByRole("combobox", { name: "People" })).toBeVisible();
    await expect(await canvas.findByText("Sentinel reassigning to 2 people.")).toBeVisible();
    await expect(button).toHaveAttribute("aria-disabled", "false");
  },
};

/** A reassignment in force: these people, those it names, and nothing sent until one changes. */
export const ReassignInForce: Story = {
  name: "Reassign in force",
  ...reassigning,
  args: {
    detail: {
      ...detail,
      assignments: [
        {
          ...assignmentRow(1),
          requirement_id: "budget",
          assignee_actor_id: people.ada.id,
          assignee_role: null,
        },
      ],
    },
    requirement: requirementOf(detail, "budget", { waitingOn: [people.ada.id] }),
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("radio", { name: "These people" })).toBeChecked();
    await expect(canvas.getByRole("button", { name: `Remove ${people.ada.name}` })).toBeVisible();
    const button = canvas.getByRole("button", { name: "Reassign" });
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(canvas.getByRole("radio", { name: "Whoever the process asks" }));
    await expect(button).toHaveAttribute("aria-disabled", "false");
  },
};

/** No one chosen: the preview's refusal is the line, said once, and the act is disabled. */
export const ReassignRefused: Story = {
  name: "Reassign refused",
  ...reassigning,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("radio", { name: "These people" }));
    await userEvent.click(canvas.getByRole("button", { name: `Remove ${people.ada.name}` }));
    await userEvent.click(canvas.getByRole("button", { name: `Remove ${people.sam.name}` }));
    await expect(await canvas.findByText("Sentinel Budget review asks someone.")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Reassign" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  },
};
