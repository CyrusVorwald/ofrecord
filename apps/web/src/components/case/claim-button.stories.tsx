import type { Action, CaseDetail } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { type ComponentProps, useState } from "react";
import { expect, screen, waitFor, within } from "storybook/test";
import { commandResult, failure, json } from "@/testing/fixtures";
import {
  asked,
  assignmentRow,
  caseQueries,
  commandApi,
  never,
  offline,
  people,
  posted,
  requirementOf,
  settled,
  storyCase,
  withToaster,
} from "@/testing/stories";
import { OwnershipLine as Line } from "./claim-button";
import { RequirementDetail } from "./requirement-detail";

/** Budget review's open pool assignment, waiting on the Finance role. */
const financePool = assignmentRow(12, {
  requirement_id: "budget",
  assignee_role: "Finance",
});

/**
 * The story case with Budget review as a pool: offering Take, or with `release` Release, or with
 * `takenBy` and no action, taken by someone.
 */
const claiming = ({ release = false, takenBy }: { release?: boolean; takenBy?: string } = {}) => {
  const base = storyCase();
  const take: Action = {
    command: "claim-assignment",
    requirementId: "budget",
    authority: "eligibility",
    ...(release ? { release: true as const } : {}),
  };
  return storyCase({
    assignments: [financePool],
    evaluation: {
      requirements: base.evaluation.requirements.map((r) =>
        r.id === "budget" && (takenBy || release)
          ? { ...r, claimedBy: takenBy ?? people.ada.id }
          : r,
      ),
      actions: [...base.evaluation.actions, ...(takenBy ? [] : [take])],
    },
  });
};
const shown = (detail: CaseDetail) => ({ detail, requirement: requirementOf(detail, "budget") });

const meta = {
  title: "Case/Claim",
  component: RequirementDetail,
  parameters: { queries: caseQueries(), url: "/?requirement=budget" },
  args: shown(claiming()),
  // Take asks for no confirmation, so a dry run never answers.
  beforeEach: commandApi(never, () => json(200, commandResult(storyCase()))),
  decorators: [
    (Story) => (
      <div className="max-w-md p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof RequirementDetail>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The line above the decision for each owner, Take and Release quiet beside it. */
const line = (canvas: { getByText: (text: RegExp) => HTMLElement }, text: RegExp) =>
  canvas.getByText(text).parentElement as HTMLElement;

/**
 * Whose the requirement is, one quiet line above the decision: a pool's role with Take and its key,
 * the reader's with Release, another's by name with nothing to press. Approve stays the only
 * primary button.
 */
export const OwnershipLine: Story = {
  name: "Ownership line",
  play: async ({ canvas }) => {
    const pool = line(canvas, /^Unassigned$/);
    const take = canvas.getByRole("button", { name: "Assign to me" });
    await expect(pool).toContainElement(take);
    await expect(take).toHaveAttribute("data-variant", "ghost");
    await expect(take).toHaveAttribute("aria-keyshortcuts", "I");
    await expect(pool).toHaveTextContent(/Assign to me\s*I$/);
    const decision = canvas.getByRole("button", { name: /^(Approve|Checking…)$/ });
    await expect(
      pool.compareDocumentPosition(decision) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const brand = canvas.getAllByRole("button").filter((b) => b.dataset.variant === "brand");
    await expect(brand).toEqual([decision]);
  },
};

/** The reader's own claim: "Assigned to you", with Release. */
export const OwnershipLineMine: Story = {
  name: "Ownership line, mine",
  args: shown(claiming({ release: true })),
  play: async ({ canvas }) => {
    const mine = line(canvas, /^Assigned to you$/);
    await expect(mine).toContainElement(canvas.getByRole("button", { name: "Unassign me" }));
    await expect(mine).toHaveTextContent("AA");
    await expect(canvas.queryByRole("button", { name: "Assign to me" })).toBeNull();
  },
};

/** Another's claim: "Assigned to Rowan Reviewer", with nothing to press. */
export const OwnershipLineTheirs: Story = {
  name: "Ownership line, theirs",
  args: shown(claiming({ takenBy: people.rowan.id })),
  play: async ({ canvas }) => {
    const theirs = line(canvas, /^Assigned to Rowan Reviewer$/);
    await expect(theirs).toHaveTextContent("RR");
    await expect(theirs.querySelector("button")).toBeNull();
  },
};

/** Take sends the claim on its press, with nothing confirmed first, and focus goes to the name. */
export const Take: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Assign to me" }));
    await waitFor(() => expect(posted).toHaveLength(1));
    await expect(posted[0]).toMatchObject({ requirement_id: "budget" });
    await expect(posted[0]).not.toHaveProperty("release");
    // The decision below asks for its own confirmation; Take asks for none.
    await expect(asked.filter((body) => !("outcome" in body))).toEqual([]);
    const heading = canvas.getByRole("heading", { level: 2, name: "Budget review" });
    await waitFor(() => expect(heading).toHaveFocus());
  },
};

/** I assigns the open requirement to the reader from anywhere on the page but a field. */
export const AssignWithI: Story = {
  name: "Assign with I",
  play: async ({ canvas, userEvent }) => {
    // In a field, here the reason in Reject's layer, i is a letter.
    await userEvent.click(canvas.getByRole("button", { name: "Reject" }));
    await userEvent.click(await screen.findByRole("textbox", { name: /Reason/ }));
    await userEvent.keyboard("i");
    await expect(posted).toEqual([]);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("i");
    await waitFor(() => expect(posted).toHaveLength(1));
    await expect(posted[0]).toMatchObject({ requirement_id: "budget" });
  },
};

/** The reader's own claim: Unassign me gives it back, as I pressed again does. */
export const Release: Story = {
  args: shown(claiming({ release: true })),
  play: async ({ canvas, userEvent }) => {
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("i");
    await waitFor(() => expect(posted).toHaveLength(1));
    await expect(posted[0]).toMatchObject({ requirement_id: "budget", release: true });
    await userEvent.click(canvas.getByRole("button", { name: "Unassign me" }));
    await waitFor(() => expect(posted).toHaveLength(2));
  },
};

/** Offline, Take is disabled and says why. */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ canvas }) => {
    const take = canvas.getByRole("button", { name: "Assign to me" });
    await expect(take).toHaveAttribute("aria-disabled", "true");
    await expect(take).toHaveAccessibleDescription("You are offline. Changes need a connection.");
  },
};

/** No one holds a pool: no line. */
export const NothingToTake: Story = {
  name: "Nothing to take",
  args: shown(storyCase()),
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("button", { name: /^(Assign to me|Unassign me)$/ })).toBeNull();
    await expect(canvas.queryByText(/^(Unassigned|Assigned to)/)).toBeNull();
  },
};

/**
 * The ownership line until "Hide the line" is pressed, as My work drops a row once its person
 * changes, so the control that sent the claim is gone before its Undo is pressed.
 */
function UntilHidden(props: ComponentProps<typeof Line>) {
  const [shown, setShown] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setShown(false)}>
        Hide the line
      </button>
      {shown && <Line {...props} />}
    </>
  );
}

/** How many claims the story was sent, the first answered as applied and the next refused. */
let claims = 0;

/**
 * Assign to me is applied and its toast offers Undo; the line goes, as the row leaves My work; Undo
 * is refused. With its control gone, the refusal is said in a toast, and no "Undone:" toast claims
 * it was undone (quality web-9, C-3, as web-1's R2-1 made it).
 */
export const TakeThenUndoRefusedAfterTheRowLeaves: Story = {
  decorators: [withToaster],
  render: (args) => <UntilHidden {...args} onDone={() => {}} />,
  beforeEach: () => {
    claims = 0;
    return commandApi(never, () =>
      claims++ === 0
        ? json(200, commandResult(claiming({ release: true })))
        : json(
            422,
            failure("refused", "Sentinel the claim cannot be given back now.", {
              refusal: {
                code: "not-claimed",
                message: "Sentinel the claim cannot be given back now.",
              },
            }),
          ),
    )();
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Assign to me" }));
    const undo = await screen.findByRole("button", { name: "Undo" });
    await userEvent.click(canvas.getByRole("button", { name: "Hide the line" }));
    await expect(canvas.queryByRole("button", { name: /^(Assign to me|Unassign me)$/ })).toBeNull();
    await userEvent.click(undo);
    await waitFor(() => expect(posted).toHaveLength(2));
    await expect(posted[1]).toMatchObject({ requirement_id: "budget", release: true });
    await expect(
      await screen.findByText("Sentinel the claim cannot be given back now."),
    ).toBeVisible();
    await expect(screen.queryByText(/^Undone:/)).toBeNull();
  },
};

/** The ownership line on the case as each claim's answer leaves it, as the case page holds it. */
function Following(props: ComponentProps<typeof Line>) {
  const [detail, setDetail] = useState(props.detail);
  return (
    <Line
      {...props}
      detail={detail}
      requirement={requirementOf(detail, "budget")}
      onDone={setDetail}
    />
  );
}

/** Lets the second claim of `UndoWhileAClaimIsSending` answer. */
let answerSecond = () => {};

/**
 * Assign to me is applied; Unassign me is pressed and still out when the first toast's Undo is
 * pressed: Undo says the claim is still being sent and sends nothing, and no "Undone:" follows
 * (quality web-9b, 7).
 */
export const UndoWhileAClaimIsSending: Story = {
  decorators: [withToaster],
  render: (args) => <Following {...args} onDone={() => {}} />,
  beforeEach: () => {
    claims = 0;
    const gate = new Promise<void>((resolve) => {
      answerSecond = resolve;
    });
    return commandApi(never, async () => {
      const n = claims++;
      if (n === 0) return json(200, commandResult(claiming({ release: true })));
      if (n === 1) await gate;
      return json(200, commandResult(claiming()));
    })();
  },
  play: async ({ userEvent }) => {
    // I assigns, and pressed again unassigns.
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("i");
    const toast = await screen.findByRole("dialog", { name: "Assigned Budget review to you" });
    await userEvent.keyboard("i");
    await waitFor(() => expect(posted).toHaveLength(2));
    await userEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await expect(
      await screen.findByText("Not undone: Budget review is still being sent."),
    ).toBeVisible();
    await settled();
    // No third claim while the second is out.
    await expect(posted).toHaveLength(2);
    await expect(screen.queryByText(/^Undone:/)).toBeNull();
    answerSecond();
    await expect(await screen.findByText("Unassigned you from Budget review")).toBeVisible();
  },
};
