import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { attributeList, records } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import {
  caseQueries,
  commenter,
  mockApi,
  OBJECT_ID,
  objectRow,
  purchasing,
  recordAttributes,
  recordRow,
} from "@/testing/stories";
import { RecordList } from "./record-list";

const listed = (items: ReturnType<typeof recordRow>[]) => [
  records.infiniteListOptions({ object_id: OBJECT_ID, limit: 50 }).queryKey,
  { pages: [{ items, next_cursor: null }], pageParams: [undefined] },
];
const queries = (items = [recordRow(1), recordRow(2)]) => [
  ...caseQueries(),
  [keys.session(), commenter()],
  [
    attributeList({ object_id: OBJECT_ID }).queryKey,
    { items: recordAttributes, next_cursor: null },
  ],
  listed(items),
];

const meta = {
  title: "Records/Record list",
  component: RecordList,
  args: { project: purchasing(), object: objectRow(), mayCreate: false },
  parameters: { queries: queries() },
  decorators: [
    (Story) => (
      <div className="max-w-3xl p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof RecordList>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Each record its title, as the server names it, then its first facts muted, the title's left out. */
export const Rows: Story = {
  play: async ({ canvas }) => {
    const list = within(canvas.getByRole("list", { name: "Purchase requests" }));
    const first = list.getByRole("link", { name: /^Sentinel vendor 1/ });
    await expect(first).toHaveAttribute(
      "href",
      `/projects/purchasing/objects/purchase-request/records/${recordRow(1).id}`,
    );
    await expect(within(first).getByText("Sentinel 1,250.00 USD")).toBeVisible();
    await expect(within(first).getAllByText(/^Sentinel vendor 1$/)).toHaveLength(1);
    // One stop of a roving focus.
    await expect(first).toHaveAttribute("tabindex", "0");
    await expect(list.getByRole("link", { name: /^Sentinel vendor 2/ })).toHaveAttribute(
      "tabindex",
      "-1",
    );
  },
};

/** An object with no records says so. */
export const Empty: Story = {
  parameters: { queries: queries([]) },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No records")).toBeVisible();
  },
};

/** A record with no text value is named by its object, its facts after the name. */
export const Untitled: Story = {
  parameters: {
    queries: queries([
      recordRow(1, {
        title: null,
        title_slug: null,
        facts: [{ slug: "amount", label: "Sentinel amount", text: "Sentinel 9.00 USD" }],
      }),
    ]),
  },
  play: async ({ canvas }) => {
    const row = canvas.getByRole("link", { name: /^Purchase request/ });
    await expect(within(row).getByText("Sentinel 9.00 USD")).toBeVisible();
  },
};

/**
 * New record, for one who may add one: a field per attribute; each problem the server names shows
 * at its field, and focus goes to the first.
 */
export const NewRecordWithProblems: Story = {
  name: "New record with problems",
  args: { mayCreate: true },
  beforeEach: () =>
    mockApi([
      [
        /POST .*\/records$/,
        () =>
          json(
            400,
            failure("invalid", "2 fields need changes.", {
              issues: [
                { path: ["values", "vendor"], message: "Sentinel vendor is required." },
                { path: ["values", "amount"], message: "Sentinel amount must be a number." },
              ],
            }),
          ),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "New record" }));
    const form = within(canvas.getByRole("form", { name: "New record" }));
    const vendor = form.getByRole("textbox", { name: "Sentinel vendor" });
    await expect(vendor).toHaveFocus();
    await userEvent.type(form.getByRole("textbox", { name: /Sentinel amount/ }), "lots");
    await userEvent.click(form.getByRole("button", { name: "Create record" }));
    await waitFor(() => expect(vendor).toHaveAccessibleDescription("Sentinel vendor is required."));
    await expect(vendor).toHaveFocus();
    await expect(form.getByRole("textbox", { name: /Sentinel amount/ })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await expect(form.getByRole("combobox", { name: /Sentinel category/ })).toBeVisible();
  },
};
