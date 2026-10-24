import type { Action, CaseDetail } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor } from "storybook/test";
import { commandResult, json } from "@/testing/fixtures";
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
  storyCase,
} from "@/testing/stories";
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
    await expect(take).toHaveAttribute("aria-keyshortcuts", "T");
    await expect(pool).toHaveTextContent(/Assign to me\s*T$/);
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

/** t takes the open requirement from anywhere on the page but a field; Shift with T releases. */
export const TakeWithT: Story = {
  name: "Take with t",
  play: async ({ canvas, userEvent }) => {
    // In a field, here the reason in Reject's layer, t is a letter.
    await userEvent.click(canvas.getByRole("button", { name: "Reject" }));
    await userEvent.click(await screen.findByRole("textbox", { name: /Reason/ }));
    await userEvent.keyboard("t");
    await expect(posted).toEqual([]);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("t");
    await waitFor(() => expect(posted).toHaveLength(1));
    await expect(posted[0]).toMatchObject({ requirement_id: "budget" });
  },
};

/** The reader's own claim: Release gives it back, as does Shift with T. */
export const Release: Story = {
  args: shown(claiming({ release: true })),
  play: async ({ canvas, userEvent }) => {
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("t");
    await userEvent.keyboard("{Shift>}T{/Shift}");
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
