import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, screen, waitFor, within } from "storybook/test";
import { commandResult, failure, json } from "@/testing/fixtures";
import { settled } from "@/testing/stability";
import {
  caseQueries,
  mockApi,
  PROJECT_ID,
  posted,
  preview,
  settled as quiet,
  storyCase,
} from "@/testing/stories";
import { RemindDialog, type RemindItem } from "./remind-dialog";

// Reminding the people a requirement waits on (docs/client/lists.md, Selection and bulk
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
    await waitFor(() => expect(dialog().getByText("Reminded about 2 of 3 steps.")).toBeVisible());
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

/**
 * Five cases: the dry runs and the sends each go three at a time, as the docs say, and a case sent
 * is not asked its dry run again once its answer drops it (quality web-10, K-5).
 */
export const SendsThreeAtATimeAndAsksNoMoreDryRuns: Story = {
  args: { items: [31, 33, 34, 35, 36].map(itemOf) },
  beforeEach: () => {
    posted.length = 0;
    const asked = new Map<number, number>();
    const flight = { now: 0, most: 0 };
    mockApi([
      [
        /\?dry_run=true$/,
        (request) => {
          const n = numberIn(request.url);
          asked.set(n, (asked.get(n) ?? 0) + 1);
          return json(200, preview(`Sentinel reminding Sam Lee on Case ${n}.`));
        },
      ],
      [
        /^POST .*\/remind$/,
        async (request, body) => {
          flight.now += 1;
          flight.most = Math.max(flight.most, flight.now);
          posted.push(body);
          await new Promise((resolve) => setTimeout(resolve, 50));
          flight.now -= 1;
          // The case reminded, whose dry runs its answer drops.
          const n = numberIn(request.url);
          const reminded = storyCase();
          return json(
            200,
            commandResult({ ...reminded, case: { ...reminded.case, id: caseIdOf(n), number: n } }),
          );
        },
      ],
    ]);
    Object.assign(sends, { asked, flight });
  },
  play: async ({ userEvent }) => {
    await settled(await screen.findByText("Sentinel reminding Sam Lee on Case 36."));
    await userEvent.click(dialog().getByRole("button", { name: "Remind" }));
    await waitFor(() => expect(dialog().getByText("Reminded about 5 of 5 steps.")).toBeVisible());
    await quiet();
    await expect(posted).toHaveLength(5);
    await expect({ most: sends.flight.most, asked: [...sends.asked.values()] }).toEqual({
      most: 3,
      asked: [1, 1, 1, 1, 1],
    });
  },
};
/** What the story's mock API heard: dry runs per case, and the most sends at once. */
const sends = { asked: new Map<number, number>(), flight: { now: 0, most: 0 } };

/**
 * Once sent, focus is on Done, which replaces Remind and says the result as its description
 * (KB-4; quality web-10, K-6).
 */
export const AfterSendingFocusIsOnDone: Story = {
  play: async ({ userEvent }) => {
    await settled(await screen.findByText("Sentinel reminding Sam Lee on Case 33."));
    await waitFor(() => expect(dialog().getByText(/reminded less than a day ago/)).toBeVisible());
    await userEvent.click(dialog().getByRole("button", { name: "Remind" }));
    const done = await dialog().findByRole("button", { name: "Done" });
    await waitFor(() => expect(done).toHaveFocus());
    await expect(done).toHaveAccessibleDescription("Reminded about 2 of 3 steps.");
  },
};
