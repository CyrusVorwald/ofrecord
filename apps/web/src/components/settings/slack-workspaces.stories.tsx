import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import type { SlackInstallReturn } from "@/lib/notifications";
import { failure, json } from "@/testing/fixtures";
import { layerShown } from "@/testing/stability";
import { administrator, mockApi, session, untilAnswered } from "@/testing/stories";
import { SlackWorkspacesSection } from "./slack-workspaces";

type Workspaces = Output<"list-chat-workspaces">;
const kettle: Workspaces["items"][number] = {
  id: "0199d0a1-0000-7000-8000-0000000000d1",
  platform: "slack",
  tenant_id: "T0FAKE0001",
  name: "Kettle Basin",
  created_at: "2026-10-11T15:00:00.000Z",
  added_by: "Avery Admin",
  needs_update: false,
};
let removed: string[] = [];
const listing = (): Workspaces => ({
  slack: true,
  items: removed.length ? [] : [kettle],
  next_cursor: null,
});

const meta = {
  title: "Settings/Slack workspaces",
  component: SlackWorkspacesSection,
  parameters: { queries: [[keys.session(), administrator()]] },
  beforeEach: () => {
    removed = [];
    mockApi([
      [
        /DELETE \/api\/v1\/chat-workspaces\/[^/]+$/,
        (request) => {
          const id = new URL(request.url).pathname.split("/").at(-1) ?? "";
          removed.push(id);
          return json(200, { id, deleted: true });
        },
      ],
      [/GET \/api\/v1\/chat-workspaces$/, () => json(200, listing())],
    ]);
  },
} satisfies Meta<typeof SlackWorkspacesSection>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The workspace by Slack's name for it; Remove asks first in a dialog, by the operation's own sentence. */
export const Added: Story = {
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText("Kettle Basin")).toBeVisible();
    await expect(canvas.getByText("Added by Avery Admin on 11 October 2026.")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Remove" }));
    const asked = await layerShown("alertdialog");
    await expect(
      asked.getByText(
        "Remove OfRecord from this Slack workspace. Approval cards stop reaching anyone in it, and cards already sent stop working.",
      ),
    ).toBeVisible();
    await userEvent.click(asked.getByRole("button", { name: "Remove from Slack" }));
    await waitFor(() => expect(removed).toEqual([kettle.id]));
    await expect(
      await canvas.findByRole("link", { name: "Add to Slack" }, { timeout: 10_000 }),
    ).toHaveAttribute("href", "/chat/slack/install");
  },
};

/** Not yet in a workspace: Add to Slack, a link to Slack's own page and back. */
export const NotAdded: Story = {
  beforeEach: () =>
    mockApi([
      [
        /GET \/api\/v1\/chat-workspaces$/,
        () => json(200, { slack: true, items: [], next_cursor: null }),
      ],
    ]),
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText("OfRecord is not in a Slack workspace yet."),
    ).toBeVisible();
  },
};

/** Back from Slack with the workspace added, the section says so at once (SA-12). */
export const ReturnedAdded: Story = {
  args: { returned: "added" },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("status")).toHaveTextContent(
      "OfRecord is in your Slack workspace. Members connect their own accounts in Notifications.",
    );
  },
};

/** Back from Slack with nothing added, the section's line for how it came back. */
const returnedEmpty = (returned: SlackInstallReturn, said: string): Story => ({
  args: { returned },
  beforeEach: () =>
    mockApi([
      [
        /GET \/api\/v1\/chat-workspaces$/,
        () => json(200, { slack: true, items: [], next_cursor: null }),
      ],
    ]),
  play: async ({ canvas }) => {
    await expect((await canvas.findByRole("status")).textContent).toBe(said);
  },
});

/** Back from Slack after Cancel, the section says nothing changed. */
export const ReturnedCancelled: Story = returnedEmpty(
  "cancelled",
  "Adding to Slack was cancelled. Nothing changed.",
);

/** Back from Slack after the session ended, the section says nothing changed, as Cancel does. */
export const ReturnedExpired: Story = returnedEmpty(
  "expired",
  "You were signed out before Slack sent you back. Nothing changed.",
);

/** A refused removal shows under the confirmation, and the workspace stays. */
export const Refused: Story = {
  beforeEach: () =>
    mockApi([
      [
        /DELETE \/api\/v1\/chat-workspaces\/[^/]+$/,
        () => json(404, failure("not_found", "That workspace was not found.")),
      ],
      [
        /GET \/api\/v1\/chat-workspaces$/,
        () => json(200, { slack: true, items: [kettle], next_cursor: null }),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Remove" }));
    const asked = await layerShown("alertdialog");
    await userEvent.click(asked.getByRole("button", { name: "Remove from Slack" }));
    await expect(await asked.findByText("That workspace was not found.")).toBeVisible();
    await expect(canvas.getByText("Kettle Basin")).toBeVisible();
  },
};

/** A deployment with no Slack, or a reader who may not add one, sees nothing. */
export const NoSlack: Story = {
  beforeEach: () =>
    mockApi([
      [
        /GET \/api\/v1\/chat-workspaces$/,
        () => json(200, { slack: false, items: [], next_cursor: null }),
      ],
    ]),
  play: async ({ canvasElement }) => {
    await untilAnswered(/GET \/api\/v1\/chat-workspaces$/);
    await expect(canvasElement.querySelector("section")).toBeNull();
  },
};

export const NotPermitted: Story = {
  parameters: { queries: [[keys.session(), session()]] },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("section")).toBeNull();
  },
};

/** Added before previews: the row asks to update its permissions, a trip to Slack and back (S3). */
export const NeedsUpdate: Story = {
  beforeEach: () => {
    mockApi([
      [
        /GET \/api\/v1\/chat-workspaces$/,
        () =>
          json(200, { slack: true, items: [{ ...kettle, needs_update: true }], next_cursor: null }),
      ],
    ]);
  },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText(/Update permissions to preview case links in Slack\./),
    ).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Update permissions" })).toHaveAttribute(
      "href",
      "/chat/slack/install",
    );
  },
};
