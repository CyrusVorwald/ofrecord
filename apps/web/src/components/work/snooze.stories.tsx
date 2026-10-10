import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor, within } from "storybook/test";
import { AssignmentList } from "@/components/assignment-list";
import { Toaster } from "@/components/toaster";
import { json } from "@/testing/fixtures";
import {
  assignmentRow,
  caseQueries,
  inPalette,
  mockApi,
  never,
  openPalette,
  projectsQuery,
} from "@/testing/stories";
import { SnoozedList } from "./snoozed-list";

/** The toast that says `title`, once it shows. */
const toast = (title: string) =>
  within(screen.getByRole("region", { name: "Notifications" })).findByRole("dialog", {
    name: title,
  });

// Snoozing a row of My work and the Snoozed view (docs/client-architecture.md, My work).

const rows = [
  assignmentRow(32, { due_at: "2026-10-03T09:00:00.000Z", due_soon: true }),
  assignmentRow(33),
];

/** Every snooze and unsnooze a story sent: the path's last part and the body. */
const sent: { action: string; body: Record<string, unknown> }[] = [];
const answering =
  (answer: (body: Record<string, unknown>) => Response | Promise<Response>) => () => {
    sent.length = 0;
    mockApi([
      [
        /^POST \/api\/v1\/assignments\/[^/]+\/(snooze|unsnooze)$/,
        (request, body) => {
          const action = new URL(request.url).pathname.split("/").pop() ?? "";
          sent.push({ action, body });
          return answer({ ...body, action });
        },
      ],
    ]);
  };
const answered = answering((body) =>
  json(200, {
    assignment_id: rows[0]?.id,
    snoozed_until: body.action === "snooze" ? body.until : null,
    at_deadline: false,
  }),
);

const meta = {
  title: "My work/Snooze",
  component: AssignmentList,
  parameters: { layout: "fullscreen", queries: [projectsQuery(), ...caseQueries()] },
  args: { rows },
  beforeEach: answered,
  decorators: [
    (Story) => (
      <main className="flex min-h-svh flex-col">
        <Story />
        <Toaster />
      </main>
    ),
  ],
} satisfies Meta<typeof AssignmentList>;
export default meta;
type Story = StoryObj<typeof meta>;

const wide = { viewport: { value: "wide" } };
const phone = { viewport: { value: "phone" } };

/**
 * h opens the current row's menu: in an hour, later today, tomorrow, and next week, each with when it ends by
 * the reader's clock, and Pick a date. A choice sends at once, and once the server answers the
 * reader hears until when.
 */
export const SnoozeWithH: Story = {
  name: "Snooze with h",
  globals: wide,
  play: async ({ userEvent }) => {
    (document.activeElement as HTMLElement | null)?.blur();
    // Before any row is current, h does nothing.
    await userEvent.keyboard("h");
    await expect(screen.queryByRole("menu")).toBeNull();
    await userEvent.keyboard("j");
    await userEvent.keyboard("h");
    const menu = within(await screen.findByRole("menu"));
    await waitFor(() => expect(menu.getByText("Snooze until")).toBeVisible());
    const items = menu.getAllByRole("menuitem").map((item) => item.textContent);
    await expect(
      items.map((text) => text?.replace(/(\d{2}:\d{2}|\w{3} \d+ \w{3}, \d{2}:\d{2})$/, "")),
    ).toEqual(["In an hour", "Later today", "Tomorrow", "Next week", "Pick a date"]);
    await expect(items[2]).toMatch(/^Tomorrow09:00$/);
    await userEvent.click(menu.getByRole("menuitem", { name: /^Tomorrow/ }));
    await waitFor(() => expect(sent).toHaveLength(1));
    await expect(sent[0]?.action).toBe("snooze");
    const until = new Date(String(sent[0]?.body.until));
    await expect([until.getHours(), until.getMinutes()]).toEqual([9, 0]);
    await expect(await toast("Snoozed Case 32 until tomorrow, 09:00.")).toBeVisible();
  },
};

/** The toast's Undo unsnoozes the row at once. */
export const UndoASnooze: Story = {
  name: "Undo a snooze",
  globals: wide,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      within(canvas.getAllByRole("listitem")[0] as HTMLElement).getByRole("button", {
        name: "Snooze",
      }),
    );
    await userEvent.click(await screen.findByRole("menuitem", { name: /^Tomorrow/ }));
    const said = await toast("Snoozed Case 32 until tomorrow, 09:00.");
    await userEvent.click(within(said).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(sent.map((s) => s.action)).toEqual(["snooze", "unsnooze"]));
  },
};

/** The row's menu offers Snooze with its key, which opens the row's snooze menu as h does. */
export const FromTheRowMenu: Story = {
  name: "From the row's menu",
  globals: wide,
  play: async ({ canvas, userEvent }) => {
    const [first] = canvas.getAllByRole("link") as HTMLElement[];
    await userEvent.pointer({ keys: "[MouseRight]", target: first as HTMLElement });
    const snooze = await screen.findByRole("menuitem", { name: /^Snooze/ });
    await expect(snooze).toHaveTextContent("SnoozeH");
    await userEvent.click(snooze);
    const menu = within(await screen.findByRole("menu"));
    await waitFor(() => expect(menu.getByText("Snooze until")).toBeVisible());
    await userEvent.click(menu.getByRole("menuitem", { name: /^Tomorrow/ }));
    await waitFor(() => expect(sent).toHaveLength(1));
    await expect(sent[0]?.action).toBe("snooze");
  },
};

/**
 * The control sits over the row's right end: seen on the current row, where the age gives way to
 * it, and unseen on the others, which keep their age.
 */
export const OnTheCurrentRow: Story = {
  name: "On the current row",
  globals: wide,
  play: async ({ canvas, userEvent }) => {
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("j");
    const [current, other] = canvas.getAllByRole("listitem") as HTMLElement[];
    const control = within(current as HTMLElement).getByRole("button", { name: "Snooze" });
    await expect(control).toHaveAttribute("aria-keyshortcuts", "H");
    await expect(getComputedStyle(control.parentElement as Element).opacity).toBe("1");
    const theirs = within(other as HTMLElement).getByRole("button", { name: "Snooze" });
    await expect(getComputedStyle(theirs.parentElement as Element).opacity).toBe("0");
    await expect(
      within(other as HTMLElement).getByText(/^Waiting since/).parentElement,
    ).toBeVisible();
    await expect(
      canvas.getAllByRole("link")[0]?.getBoundingClientRect().height,
    ).toBeLessThanOrEqual(36);
  },
};

/** Pick a date opens a day and a time beside the menu, tomorrow at 09:00 at first; a time typed is taken. */
export const PickADate: Story = {
  name: "Pick a date",
  globals: wide,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      within(canvas.getAllByRole("listitem")[1] as HTMLElement).getByRole("button", {
        name: "Snooze",
      }),
    );
    await userEvent.click(await screen.findByRole("menuitem", { name: "Pick a date" }));
    const field = await screen.findByLabelText("Snooze until");
    await waitFor(() => expect(field).toHaveFocus());
    const time = screen.getByLabelText("At");
    await expect(time).toHaveValue("09:00");
    await userEvent.clear(field);
    await userEvent.type(field, "2099-03-04");
    await userEvent.clear(time);
    await userEvent.type(time, "15:30");
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Snooze" }),
    );
    await waitFor(() => expect(sent).toHaveLength(1));
    await expect(sent[0]?.body.until).toBe(new Date(2099, 2, 4, 15, 30).toISOString());
  },
};

/** A time gone is refused in the field, and nothing is sent. */
export const PickADayGone: Story = {
  name: "Pick a day gone",
  globals: wide,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      within(canvas.getAllByRole("listitem")[1] as HTMLElement).getByRole("button", {
        name: "Snooze",
      }),
    );
    await userEvent.click(await screen.findByRole("menuitem", { name: "Pick a date" }));
    const field = await screen.findByLabelText("Snooze until");
    await userEvent.clear(field);
    await userEvent.type(field, "2020-01-01");
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Snooze" }),
    );
    await expect(await screen.findByText("Choose a time still to come.")).toBeVisible();
    await expect(sent).toEqual([]);
  },
};

/** An overdue row cannot be snoozed: its menu says why, and offers no time. */
export const OverdueStays: Story = {
  name: "Overdue stays",
  globals: wide,
  args: { rows: [assignmentRow(40, { overdue: true, due_at: "2026-09-01T09:00:00.000Z" })] },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Snooze" }));
    const menu = within(await screen.findByRole("menu"));
    await waitFor(() =>
      expect(menu.getByText("This is overdue, so it stays in your work.")).toBeVisible(),
    );
    const [only, ...more] = menu.getAllByRole("menuitem");
    await expect(only).toHaveAttribute("aria-disabled", "true");
    await expect(more).toEqual([]);
  },
};

/** The time asked was past the deadline: the server moved it there, and the reader is told. */
export const MovedToTheDeadline: Story = {
  name: "Moved to the deadline",
  globals: wide,
  beforeEach: answering(() =>
    json(200, {
      assignment_id: rows[0]?.id,
      snoozed_until: new Date(2099, 0, 5, 9).toISOString(),
      at_deadline: true,
    }),
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      within(canvas.getAllByRole("listitem")[0] as HTMLElement).getByRole("button", {
        name: "Snooze",
      }),
    );
    await userEvent.click(await screen.findByRole("menuitem", { name: /^Next week/ }));
    await expect(
      await toast("Snoozed Case 32 until its deadline, Mon 5 Jan, 09:00."),
    ).toBeVisible();
  },
};

/** While it sends, the control shows it is busy; a refusal shows under the row. */
export const Sending: Story = {
  globals: wide,
  beforeEach: answering(never),
  play: async ({ canvas, userEvent }) => {
    const control = within(canvas.getAllByRole("listitem")[0] as HTMLElement).getByRole("button", {
      name: "Snooze",
    });
    await userEvent.click(control);
    await userEvent.click(await screen.findByRole("menuitem", { name: /^Later today/ }));
    await waitFor(() => expect(control).toHaveAttribute("aria-busy", "true"));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  },
};

export const Refused: Story = {
  globals: wide,
  beforeEach: answering(() =>
    json(400, {
      error: {
        code: "invalid",
        message: "This is overdue, so it stays in your work.",
        request_id: "r",
      },
    }),
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      within(canvas.getAllByRole("listitem")[0] as HTMLElement).getByRole("button", {
        name: "Snooze",
      }),
    );
    await userEvent.click(await screen.findByRole("menuitem", { name: /^Tomorrow/ }));
    await expect(
      await canvas.findByText("This is overdue, so it stays in your work."),
    ).toBeVisible();
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  },
};

/**
 * The palette offers Snooze with its key for the current row alone, under its case, first; it opens
 * that row's menu.
 */
export const SnoozeFromThePalette: Story = {
  name: "Snooze from the palette",
  globals: wide,
  decorators: [inPalette],
  play: async ({ canvas, userEvent }) => {
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("j");
    await userEvent.keyboard("j");
    await expect(canvas.getAllByRole("link")[1]).toHaveAttribute("data-active");
    await openPalette(userEvent);
    const first = (await screen.findAllByRole("group"))[0] as HTMLElement;
    await expect(first).toHaveAccessibleName("Case 33");
    await expect(
      screen
        .getAllByRole("option")
        .map((o) => o.textContent)
        .filter((o) => o?.startsWith("Snooze")),
    ).toEqual(["SnoozeH"]);
    await userEvent.click(within(first).getByRole("option", { name: /^Snooze/ }));
    const menu = await screen.findByRole("menu");
    await waitFor(() => expect(menu).toBeVisible());
    await expect(canvas.getAllByRole("link")[1]).toHaveAttribute("data-active");
  },
};

/** On a phone the control is a 44 px target after every row, and the page does not scroll sideways. */
export const PhoneTapTarget: Story = {
  name: "Phone tap target",
  globals: phone,
  play: async ({ canvas }) => {
    for (const control of canvas.getAllByRole("button", { name: "Snooze" })) {
      const box = control.getBoundingClientRect();
      await expect(box.width).toBeGreaterThanOrEqual(44);
      await expect(box.height).toBeGreaterThanOrEqual(44);
    }
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  },
};

const snoozed = [
  assignmentRow(50, { snoozed_until: new Date(2099, 0, 5, 9).toISOString() }),
  assignmentRow(51, { snoozed_until: new Date(2099, 0, 6, 9).toISOString() }),
];

/**
 * The Snoozed view: each row's case, what it asks, and when it comes back, with Unsnooze; Shift
 * with H unsnoozes the current row, and the reader hears it is back.
 */
export const SnoozedRows: StoryObj<typeof SnoozedList> = {
  name: "Snoozed rows",
  globals: wide,
  render: () => <SnoozedList rows={snoozed} />,
  play: async ({ canvas, userEvent }) => {
    const [first] = canvas.getAllByRole("listitem") as HTMLElement[];
    await expect(within(first as HTMLElement).getByText("Until Mon 5 Jan, 09:00")).toBeVisible();
    await expect(within(first as HTMLElement).getByRole("link")).toHaveTextContent("Case 50");
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("j");
    await userEvent.keyboard("{Shift>}H{/Shift}");
    await waitFor(() => expect(sent).toHaveLength(1));
    await expect(sent[0]?.action).toBe("unsnooze");
    await expect(await toast("Case 50 is back in your work.")).toBeVisible();
    await userEvent.click(canvas.getAllByRole("button", { name: "Unsnooze" })[1] as HTMLElement);
    await waitFor(() => expect(sent).toHaveLength(2));
  },
};

/** With nothing snoozed, the view says how to snooze. */
export const NothingSnoozed: StoryObj<typeof SnoozedList> = {
  name: "Nothing snoozed",
  render: () => <SnoozedList rows={[]} />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Nothing is snoozed" })).toBeVisible();
  },
};

/** On a phone a snoozed row's Unsnooze is a 44 px target, and the page does not scroll sideways. */
export const SnoozedOnAPhone: StoryObj<typeof SnoozedList> = {
  name: "Snoozed on a phone",
  globals: phone,
  render: () => <SnoozedList rows={snoozed} />,
  play: async ({ canvas }) => {
    for (const control of canvas.getAllByRole("button", { name: "Unsnooze" })) {
      await expect(control.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    }
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  },
};
