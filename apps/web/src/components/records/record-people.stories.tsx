import { operations } from "@ofrecord/schemas/operations";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { failure, json } from "@/testing/fixtures";
import { expectStill, layerShown } from "@/testing/stability";
import {
  administrator,
  directoryQuery,
  mockApi,
  people,
  phone,
  recordId,
  session,
} from "@/testing/stories";
import { RecordPeople } from "./record-people";

const party = recordId(7);
const person = (n: number, name: string, fields: Record<string, unknown> = {}) => ({
  actor_id: `0190a000-0000-7000-8000-0000000005${String(n).padStart(2, "0")}`,
  display_name: name,
  email: `${name.split(" ")[0]?.toLowerCase()}@ferncliff.example`,
  party_record_id: party,
  invited_by_actor_id: people.ada.id,
  invited_at: "2026-09-03T09:00:00.000Z",
  last_acted_at: null,
  disabled_at: null,
  disabled_by_actor_id: null,
  email_state: null,
  disabling: null,
  ...fields,
});
const dana = person(1, "Dana Reyes", {
  last_acted_at: "2026-09-12T10:00:00.000Z",
  disabling: {
    open_cases: 2,
    unasked_cases: 0,
    confirmation:
      "Disable Dana Reyes. Their links stop working, and the 2 open cases that ask them still ask someone else.",
  },
});
const theo = person(2, "Theo Marsh", {
  disabling: {
    open_cases: 0,
    unasked_cases: 0,
    confirmation: "Disable Theo Marsh. Their links stop working, and no open case asks them.",
  },
});
const owen = person(3, "Owen Pruitt", {
  disabled_at: "2026-10-04T09:00:00.000Z",
  disabled_by_actor_id: people.ada.id,
});

const meta = {
  title: "Records/People",
  component: RecordPeople,
  args: { recordId: party, people: [dana, theo] },
  parameters: { queries: [directoryQuery, [keys.session(), administrator()]] },
  decorators: [
    (Story) => (
      <div className="max-w-3xl p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof RecordPeople>;
export default meta;
type Story = StoryObj<typeof meta>;

/** No one yet: the count, and that no one is, with Invite in the heading. */
export const NoOne: Story = {
  name: "No one invited",
  args: { people: [] },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "People 0" })).toBeVisible();
    await expect(canvas.getByText("No one is invited.", { exact: true })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Invite" })).toBeVisible();
  },
};

/**
 * Each person's name over their email, who invited them and when, and when they last acted, if
 * they have; no control shows on a row at rest from 768 px.
 */
export const Some: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "People 2" })).toBeVisible();
    const rows = within(canvas.getByRole("list", { name: "People" })).getAllByRole("listitem");
    await expect(rows[0]).toHaveTextContent(
      "Dana Reyesdana@ferncliff.example · Invited 3 September 2026 by Ada Approver · Last acted 12 September 2026",
    );
    await expect(rows[1]).toHaveTextContent(
      /theo@ferncliff\.example · Invited 3 September 2026 by Ada Approver$/,
    );
    const menu = within(rows[0] as HTMLElement).getByRole("button", { name: "Disable Dana Reyes" });
    await expect(getComputedStyle(menu).opacity).toBe("0");
  },
};

/** At 390 px each row is still two lines, the second cut at its end, with no page scroll. */
export const Phone: Story = {
  name: "Two lines, phone",
  globals: phone,
  play: async ({ canvas }) => {
    for (const row of within(canvas.getByRole("list", { name: "People" })).getAllByRole(
      "listitem",
    )) {
      for (const line of row.querySelectorAll(
        "[data-slot=item-title], [data-slot=item-description]",
      ))
        await expect(line.getBoundingClientRect().height).toBeLessThanOrEqual(20);
    }
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  },
};

/**
 * A disabled person stays, after the enabled and not counted, muted, with who disabled them and
 * when; their menu offers Enable.
 */
export const OneDisabled: Story = {
  name: "One disabled",
  args: { people: [dana, owen] },
  beforeEach: () =>
    mockApi([
      [/POST .*\/participants$/, (_r, body) => json(201, { ...owen, ...body, disabled_at: null })],
    ]),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("heading", { name: "People 1" })).toBeVisible();
    const row = within(canvas.getAllByRole("listitem")[1] as HTMLElement);
    await expect(
      row.getByText("owen@ferncliff.example · Disabled 4 October 2026 by Ada Approver"),
    ).toBeVisible();
    await userEvent.click(row.getByRole("button", { name: "Enable Owen Pruitt" }));
    await userEvent.click(await within(document.body).findByRole("menuitem", { name: "Enable" }));
    const asked = await layerShown("alertdialog");
    await expect(
      asked.getByText(operations["invite-external-participant"].confirmation),
    ).toBeVisible();
    await waitFor(() => expect(asked.getByRole("button", { name: "Cancel" })).toHaveFocus());
  },
};

/**
 * Invite opens a dialog over the page, which never moves (CT-3): what they may do said once, Name
 * then Email, and Invite; after the server answers, it closes.
 */
export const Form: Story = {
  name: "The invite form",
  beforeEach: () =>
    mockApi([[/POST .*\/participants$/, (_r, body) => json(201, { ...theo, ...body })]]),
  play: async ({ canvas, userEvent }) => {
    await expectStill(canvas.getByRole("button", { name: "Invite" }), "press");
    const form = await layerShown("dialog", "Invite someone");
    const dialog = within(document.body).getByRole("dialog", { name: "Invite someone" });
    await waitFor(() => expect(form.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await expect(dialog).toHaveAccessibleDescription(
      "They get an email each time a case asks them for something, and see only what it asks. They never sign in or pay for a seat.",
    );
    await userEvent.type(form.getByRole("textbox", { name: "Name" }), "Theo Marsh");
    await userEvent.type(form.getByRole("textbox", { name: "Email" }), "theo@ferncliff.example");
    await userEvent.click(form.getByRole("button", { name: "Invite" }));
    await waitFor(() => expect(within(document.body).queryByRole("dialog")).toBeNull());
  },
};

/** An address another person holds shows at Email in the server's words, which takes focus. */
export const Taken: Story = {
  name: "An address taken",
  args: { inviting: true },
  beforeEach: () =>
    mockApi([
      [
        /POST .*\/participants$/,
        () =>
          json(
            409,
            failure("conflict", "That address belongs to Rowan Reviewer, a member.", {
              issues: [
                { path: ["email"], message: "That address belongs to Rowan Reviewer, a member." },
              ],
            }),
          ),
      ],
    ]),
  play: async ({ userEvent }) => {
    const dialog = within(await within(document.body).findByRole("dialog"));
    const email = dialog.getByRole("textbox", { name: "Email" });
    await userEvent.type(dialog.getByRole("textbox", { name: "Name" }), "Rowan");
    await userEvent.type(email, "reviewer@example.com");
    await userEvent.click(dialog.getByRole("button", { name: "Invite" }));
    await waitFor(() => expect(email).toHaveFocus());
    await expect(email).toHaveAttribute("aria-invalid", "true");
    await expect(email).toHaveAccessibleDescription(
      "That address belongs to Rowan Reviewer, a member.",
    );
  },
};

/**
 * Disable asks first in a dialog with the sentence the row carries, what it would close, Cancel
 * focused, and is no Undo: once the server answers, it closes, focus is back on the row, and
 * nothing offers to take it back.
 */
export const Confirmation: Story = {
  name: "The disable confirmation",
  beforeEach: () =>
    mockApi([
      [
        /POST .*\/participants\/[^/]+\/disable$/,
        () => json(200, { ...dana, disabled_at: "2026-10-11T09:00:00.000Z" }),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    const row = within(canvas.getAllByRole("listitem")[0] as HTMLElement);
    await userEvent.click(row.getByRole("button", { name: "Disable Dana Reyes" }));
    await userEvent.click(await within(document.body).findByRole("menuitem", { name: "Disable" }));
    const asked = await layerShown("alertdialog");
    await expect(
      asked.getByText(
        "Disable Dana Reyes. Their links stop working, and the 2 open cases that ask them still ask someone else.",
      ),
    ).toBeVisible();
    await waitFor(() => expect(asked.getByRole("button", { name: "Cancel" })).toHaveFocus());
    await userEvent.click(asked.getByRole("button", { name: "Disable" }));
    await waitFor(() => expect(within(document.body).queryByRole("alertdialog")).toBeNull());
    await expect(canvas.queryByRole("button", { name: /Undo/ })).toBeNull();
    await expect(within(document.body).queryByRole("status")).toBeNull();
  },
};

/** One who does not manage members reads the people, with no Invite and no menu. */
export const Reader: Story = {
  parameters: { queries: [directoryQuery, [keys.session(), session()]] },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Dana Reyes")).toBeVisible();
    await expect(canvas.queryByRole("button")).toBeNull();
  },
};
