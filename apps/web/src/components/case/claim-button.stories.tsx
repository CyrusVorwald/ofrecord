import type { Action } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import { commandResult, json } from "@/testing/fixtures";
import {
  asked,
  caseQueries,
  commandApi,
  never,
  offline,
  posted,
  requirementOf,
  storyCase,
} from "@/testing/stories";
import { RequirementDetail } from "./requirement-detail";

/** The story case offering Take, or with `release` Release, on Budget review. */
const claiming = (release = false) => {
  const action: Action = {
    command: "claim-assignment",
    requirementId: "budget",
    authority: "eligibility",
    ...(release ? { release: true as const } : {}),
  };
  return storyCase({ evaluation: { actions: [action] } });
};
const detail = claiming();

const meta = {
  title: "Case/Claim",
  component: RequirementDetail,
  parameters: { queries: caseQueries(), url: "/?requirement=budget" },
  args: { detail, requirement: requirementOf(detail, "budget") },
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

/** A pool the reader may take: Take sends the claim on its press, with nothing confirmed first. */
export const Take: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Take" }));
    await waitFor(() => expect(posted).toHaveLength(1));
    await expect(posted[0]).toMatchObject({ requirement_id: "budget" });
    await expect(posted[0]).not.toHaveProperty("release");
    await expect(asked).toEqual([]);
    const heading = canvas.getByRole("heading", { level: 2, name: "Budget review" });
    await waitFor(() => expect(heading).toHaveFocus());
  },
};

/** The reader's own claim: Release gives it back. */
export const Release: Story = {
  args: { detail: claiming(true), requirement: requirementOf(claiming(true), "budget") },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.queryByRole("button", { name: "Take" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Release" }));
    await waitFor(() => expect(posted).toHaveLength(1));
    await expect(posted[0]).toMatchObject({ requirement_id: "budget", release: true });
  },
};

/** Offline, Take is disabled and says why. */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ canvas }) => {
    const take = canvas.getByRole("button", { name: "Take" });
    await expect(take).toHaveAttribute("aria-disabled", "true");
    await expect(take).toHaveAccessibleDescription("You are offline. Changes need a connection.");
  },
};

/** Nothing to take: no control. */
export const NothingToTake: Story = {
  name: "Nothing to take",
  args: { detail: storyCase(), requirement: requirementOf(storyCase(), "budget") },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("button", { name: /^(Take|Release)$/ })).toBeNull();
  },
};
