import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { failure, json } from "@/testing/fixtures";
import { administrator, mockApi, offline, session, withShell } from "@/testing/stories";
import { NotificationsPage } from "./notifications";

type Preferences = Output<"get-notification-preferences">;
/** The defaults, the reader's time zone known. */
const defaults: Preferences = {
  modes: {
    mentioned: "daily",
    replied: "daily",
    decided: "off",
    commented: "off",
    checks_ceiling_raised: "daily",
    view_matched: "off",
  },
  always_at_once: [
    "assigned",
    "reassigned",
    "returned",
    "overdue",
    "resent",
    "invited",
    "job_failed",
  ],
  time_zone: "Europe/London",
  summary_hour: 8,
  time_zone_chosen: false,
};
const queries = (preferences: Preferences, reader = session()) => [
  [keys.notificationPreferences(), preferences],
  [keys.session(), reader],
  // Teams has its own stories (teams.stories.tsx); here the deployment does not use it.
  [keys.chatIdentities(), { teams: false, items: [] }],
];
let sent: Record<string, unknown>[] = [];

const meta = {
  title: "Settings/Notifications",
  component: NotificationsPage,
  parameters: { layout: "fullscreen", queries: queries(defaults) },
  beforeEach: () => {
    sent = [];
    const stored = () =>
      Object.assign({}, defaults, ...sent, {
        modes: Object.assign({}, defaults.modes, ...sent.map((change) => change.modes)),
      });
    mockApi([
      [
        /PATCH \/api\/v1\/notification-preferences$/,
        (_request, body) => {
          sent.push(body);
          return json(200, stored());
        },
      ],
      [/GET \/api\/v1\/notification-preferences$/, () => json(200, stored())],
      [/GET \/api\/v1\/whoami$/, () => json(200, session())],
    ]);
  },
  decorators: [withShell],
} satisfies Meta<typeof NotificationsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const group = (canvas: ReturnType<typeof within>, name: string) =>
  within(canvas.getByRole("group", { name }));

/**
 * Each kind the reader may change is a group of At once, Daily summary, and Off, its mode chosen;
 * the kinds always sent at once are listed with why; and the summary says when it comes. A choice
 * sends that kind alone and stays chosen once the server answers.
 */
export const Defaults: Story = {
  play: async ({ canvas, userEvent }) => {
    // Check ceiling is told to administrators alone, so a member is offered no choice for it.
    await expect(canvas.queryByRole("group", { name: "Check ceiling" })).toBeNull();
    for (const name of ["Mentions", "Replies"]) {
      const modes = group(canvas, name).getAllByRole("radio");
      await expect(modes.map((m) => m.closest("label")?.textContent)).toEqual([
        "At once",
        "Daily summary",
        "Off",
      ]);
      await expect(group(canvas, name).getByRole("radio", { name: "Daily summary" })).toBeChecked();
    }
    await expect(
      canvas.getByRole("list", {
        description:
          "These ask you to act, and their email carries what you need to act on it, so they always come at once.",
      }),
    ).toHaveTextContent("Something is waiting on you");
    await expect(canvas.getByText("Each morning at 08:00, Europe/London.")).toBeVisible();
    // The time zone is Profile's (SA-13), one link away.
    await expect(canvas.getByRole("link", { name: "Change your time zone" })).toHaveAttribute(
      "href",
      "/settings/profile",
    );
    const replies = group(canvas, "Replies");
    await userEvent.click(replies.getByRole("radio", { name: "At once" }));
    await waitFor(() => expect(sent).toEqual([{ modes: { replied: "immediate" } }]));
    await expect(replies.getByRole("radio", { name: "At once" })).toBeChecked();
    await expect(replies.getByRole("radio", { name: "At once" })).toHaveFocus();
    // The others keep theirs.
    await expect(
      group(canvas, "Mentions").getByRole("radio", { name: "Daily summary" }),
    ).toBeChecked();
  },
};

/** An administrator, who is told when the check ceiling is raised, chooses how for it too. */
export const Administrator: Story = {
  parameters: { queries: queries(defaults, administrator()) },
  beforeEach: () =>
    mockApi([
      [/GET \/api\/v1\/notification-preferences$/, () => json(200, defaults)],
      [/GET \/api\/v1\/whoami$/, () => json(200, administrator())],
    ]),
  play: async ({ canvas }) => {
    const ceiling = group(canvas, "Check ceiling");
    await expect(ceiling.getByRole("radio", { name: "Daily summary" })).toBeChecked();
    await expect(
      canvas.getByText("This deployment lets checks do more in your organization."),
    ).toBeVisible();
  },
};

/** The arrow keys move a kind's choice, as a radio group's do, and each move is sent. */
export const Keyboard: Story = {
  play: async ({ canvas, userEvent }) => {
    const mentions = group(canvas, "Mentions");
    await userEvent.click(mentions.getByRole("radio", { name: "Daily summary" }));
    await userEvent.keyboard("{ArrowRight}");
    await expect(mentions.getByRole("radio", { name: "Off" })).toBeChecked();
    await waitFor(() => expect(sent).toEqual([{ modes: { mentioned: "off" } }]));
  },
};

const refusal = "Sentinel refused setting.";

/** A refusal puts the stored mode back and shows under the kind that sent it. */
export const Refused: Story = {
  beforeEach: () =>
    mockApi([
      [/PATCH \/api\/v1\/notification-preferences$/, () => json(400, failure("invalid", refusal))],
      [/GET \/api\/v1\/notification-preferences$/, () => json(200, defaults)],
    ]),
  play: async ({ canvas, userEvent }) => {
    const mentions = group(canvas, "Mentions");
    await userEvent.click(mentions.getByRole("radio", { name: "Off" }));
    await expect(await canvas.findByText(refusal)).toBeVisible();
    await waitFor(() =>
      expect(mentions.getByRole("radio", { name: "Daily summary" })).toBeChecked(),
    );
  },
};

/** Offline, the page says once why, and every choice is disabled. */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ canvas }) => {
    const why = "You are offline. Changes need a connection.";
    await expect(canvas.getAllByText(why)).toHaveLength(1);
    for (const radio of canvas.getAllByRole("radio")) await expect(radio).toBeDisabled();
    await expect(canvas.getByRole("group", { name: "Mentions" })).toHaveAccessibleDescription(why);
  },
};

/** The page names itself, with its one line from the settings' map (SA-13). */
export const InTheSettings: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { level: 1, name: "Notifications" })).toBeVisible();
    await expect(canvas.getByText(/How you hear of each kind of notice/)).toBeVisible();
  },
};
