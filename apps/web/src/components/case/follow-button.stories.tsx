import type { CaseDetail } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor } from "storybook/test";
import { ROUTE_ANNOUNCER } from "@/lib/title";
import { json } from "@/testing/fixtures";
import { mockApi, storyCase } from "@/testing/stories";
import { FollowButton, useFollow } from "./follow-button";

// Follow on the case (wave 7, daily walkthrough D-7), as Linear's ⇧S and its Activity heading's
// Unsubscribe: a plain button named by its act, a bell showing the state.

const sent: string[] = [];

/** The case's header and its Comments heading, both on one `useFollow`, as the case page holds it. */
function OnTheCase({ detail }: { detail: CaseDetail }) {
  const follow = useFollow(detail);
  return (
    <div className="flex items-center justify-between gap-4 p-4">
      <FollowButton follow={follow} />
      <FollowButton follow={follow} text />
      {/* The shell's polite live region, as the app shell holds it. */}
      <p id={ROUTE_ANNOUNCER} aria-live="polite" className="sr-only" />
    </div>
  );
}

const meta = {
  title: "Case/Follow",
  component: OnTheCase,
  args: { detail: { ...storyCase(), following: true } },
  beforeEach: () => {
    sent.length = 0;
    mockApi([
      [
        /^POST .*\/cases\/[^/]+\/(un)?follow$/,
        (request) => {
          const following = !request.url.endsWith("/unfollow");
          sent.push(following ? "follow" : "unfollow");
          return json(200, { case_id: storyCase().case.id, following });
        },
      ],
    ]);
  },
} satisfies Meta<typeof OnTheCase>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Followed: the act's name is Unfollow and the bell is plain; a press unfollows at once in both
 * places, with no pressed state to read (sweep web f-10), and sends one write.
 */
export const Following: Story = {
  play: async ({ canvas, userEvent }) => {
    const [icon] = canvas.getAllByRole("button", { name: "Unfollow" });
    await expect(icon).not.toHaveAttribute("aria-pressed");
    await expect(canvas.getAllByRole("button", { name: "Unfollow" })).toHaveLength(2);
    await userEvent.click(icon as HTMLElement);
    await waitFor(() => expect(canvas.getAllByRole("button", { name: "Follow" })).toHaveLength(2));
    await waitFor(() => expect(sent).toEqual(["unfollow"]));
    // Seen where it was made, a press says nothing in a toast (interaction standard FB-1), and
    // a screen reader hears it politely (review N3).
    await expect(screen.queryByRole("dialog", { name: /^Unfollowed/ })).toBeNull();
    await waitFor(() =>
      expect(document.getElementById(ROUTE_ANNOUNCER)).toHaveTextContent(/^Unfollowed Case \d+$/),
    );
  },
};

/** Not followed: Follow, the bell struck through. */
export const NotFollowing: Story = {
  name: "Not following",
  args: { detail: { ...storyCase(), following: false } },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole("button", { name: "Follow" })).toHaveLength(2);
  },
};
