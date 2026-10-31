import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, screen, waitFor, within } from "storybook/test";
import { commandResult, failure, json } from "@/testing/fixtures";
import { settled } from "@/testing/stability";
import { caseQueries, mockApi, PROJECT_ID, posted, preview, storyCase } from "@/testing/stories";
import { RemindDialog, type RemindItem } from "./remind-dialog";

// Reminding the people a requirement waits on (docs/client-architecture.md, Selection and bulk
// actions; wave 7, CL-3).

const caseIdOf = (n: number) => `0190a000-0000-7000-8000-0000000c0${String(n).padStart(3, "0")}`;
const numberIn = (url: string) =>
  Number(/cases\/0190a000-0000-7000-8000-0000000c0(\d+)/.exec(url)?.[1]);

const itemOf = (n: number): RemindItem => ({
  id: `item-${n}`,
  projectId: PROJECT_ID,
  caseId: caseIdOf(n),
  caseNumber: n,
  title: `Sentinel case title ${n}`,
  requirementId: "budget",
  requirementName: "Sentinel budget review",
});

/** Each dry run names whom it reminds, but Case 32's, reminded today; each remind is recorded. */
const remindApi = () => {
  posted.length = 0;
  mockApi([
    [
      /\?dry_run=true$/,
      (request) => {
        const n = numberIn(request.url);
        return n === 32
          ? json(
              422,
              failure("refused", "Sentinel budget review was reminded less than a day ago.", {
                refusal: { code: "remind-too-soon", message: "Sentinel reminded today." },
              }),
            )
          : json(200, preview(`Sentinel reminding Sam Lee on Case ${n}.`));
      },
    ],
    [
      /^POST .*\/remind$/,
      (_request, body) => {
        posted.push(body);
        return json(200, commandResult(storyCase()));
      },
    ],
  ]);
};

const meta = {
  title: "Selection/Remind",
  component: RemindDialog,
  parameters: { queries: caseQueries() },
  args: { items: [31, 32, 33].map(itemOf), open: true, onOpenChange: fn() },
  beforeEach: remindApi,
} satisfies Meta<typeof RemindDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

const dialog = () => within(screen.getByRole("dialog"));

/**
 * Each case says whom it would remind, in the server's words, or why it will not; Remind sends one
 * command for each case it may, says how each went, and offers no undo, which it says before.
 */
export const RemindSome: Story = {
  name: "Remind on some cases",
  play: async ({ userEvent }) => {
    await settled(await screen.findByText("Sentinel reminding Sam Lee on Case 33."));
    // Each case's preview answers in its own time.
    await waitFor(() => expect(dialog().getByText(/reminded less than a day ago/)).toBeVisible());
    await expect(dialog().getByText(/A notice cannot be unsent/)).toBeVisible();
    await userEvent.click(dialog().getByRole("button", { name: "Remind" }));
    await waitFor(() =>
      expect(dialog().getByText("Reminded about 2 of 3 requirements.")).toBeVisible(),
    );
    await expect(posted).toHaveLength(2);
    await expect(dialog().getAllByText("Reminded")).toHaveLength(2);
    await expect(dialog().getByRole("button", { name: "Done" })).toBeVisible();
  },
};

/** With none that may be reminded, Remind waits and says why. */
export const RemindNone: Story = {
  name: "Remind on none",
  args: { items: [itemOf(32)] },
  play: async () => {
    await waitFor(() => expect(dialog().getByText(/reminded less than a day ago/)).toBeVisible());
    const remind = dialog().getByRole("button", { name: "Remind" });
    await expect(remind).toHaveAttribute("aria-disabled", "true");
    await expect(remind).toHaveAccessibleDescription("None of these can be reminded now.");
  },
};
