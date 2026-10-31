import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, waitFor, within } from "storybook/test";
import { projectList, recordHistory } from "@/lib/tables";
import { caseQueries, people, recordId, valueRow } from "@/testing/stories";
import { AttributeHistory, ValueHistory } from "./value-history";

const id = recordId(1);
const made = "2026-09-01T09:00:00.000Z";

/** One create of three values in the same second, then two later changes by another person. */
const history = [
  valueRow(5, {
    attribute: "amount",
    attribute_name: "Sentinel amount",
    text: "Sentinel 2,000.00 USD",
    active_from: "2026-09-04T09:00:00.000Z",
  }),
  valueRow(4, {
    attribute: "vendor",
    attribute_name: "Sentinel vendor",
    text: "Sentinel vendor now",
    active_from: "2026-09-03T09:00:00.000Z",
    created_by_actor_id: people.riley.id,
  }),
  valueRow(3, {
    attribute: "vendor",
    attribute_name: "Sentinel vendor",
    text: "Sentinel vendor before",
    value: "Vendor before",
    active_from: made,
    active_until: "2026-09-03T09:00:00.000Z",
    channel: "api",
  }),
  valueRow(2, {
    attribute: "amount",
    attribute_name: "Sentinel amount",
    active_from: made,
    channel: "api",
  }),
  valueRow(1, {
    attribute: "code",
    attribute_name: "Sentinel code",
    active_from: made,
    channel: "api",
  }),
];

const queries = [
  ...caseQueries(),
  [projectList.queryKey, { items: [], next_cursor: null }],
  [
    recordHistory.infiniteListOptions({ record_id: id, limit: 50 }).queryKey,
    { pages: [{ items: history, next_cursor: null }], pageParams: [undefined] },
  ],
  // One value's own history, which the server reads by its attribute (M2).
  [
    recordHistory.infiniteListOptions({ record_id: id, attribute: "vendor", limit: 50 }).queryKey,
    {
      pages: [{ items: history.filter((v) => v.attribute === "vendor"), next_cursor: null }],
      pageParams: [undefined],
    },
  ],
];

const meta = {
  title: "Records/Value history",
  component: ValueHistory,
  args: { recordId: id, asOf: undefined, createdAt: made, projectSlug: "purchasing" },
  parameters: { queries },
  decorators: [
    (Story) => (
      <div className="max-w-3xl p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ValueHistory>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Acts, not rows: the latest two, then Show all history; the create of three values is one line,
 * which opens to its values; each time is how long ago, linking to the record as it stood then.
 */
export const Acts: Story = {
  play: async ({ canvas, userEvent }) => {
    const acts = within(canvas.getByRole("list", { name: "History" }));
    await expect(acts.getAllByRole("listitem")).toHaveLength(2);
    await expect(
      acts.getByRole("button", { name: /Rowan Reviewer changed Sentinel amount/ }),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Show all history" }));
    const created = canvas.getByRole("button", {
      name: /Rowan Reviewer created this record through the API/,
    });
    await expect(created).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(created);
    const item = within(created.closest("li") as HTMLElement);
    await expect(item.getByText("Sentinel code")).toBeVisible();
    await expect(item.getByText("Sentinel vendor before")).toBeVisible();
    await expect(
      item.getByRole("link", { name: "The record as of 1 September 2026, 09:00:00 UTC" }),
    ).toHaveAttribute("href", "/?as_of=2026-09-01T09%3A00%3A00.000Z");
  },
};

/**
 * A change an import made names the file after "by import" (records-lists RL-6), a link to the
 * import's page where the record's address names its object; here, with none, its name alone.
 */
export const ByImport: Story = {
  parameters: {
    queries: [
      ...caseQueries(),
      [projectList.queryKey, { items: [], next_cursor: null }],
      [
        recordHistory.infiniteListOptions({ record_id: id, limit: 50 }).queryKey,
        {
          pages: [
            {
              items: [
                valueRow(6, {
                  attribute: "amount",
                  attribute_name: "Sentinel amount",
                  active_from: "2026-09-05T09:00:00.000Z",
                  channel: "import",
                  import: { id: "0190a000-0000-7000-8000-00000000f101", file_name: "parties.csv" },
                }),
              ],
              next_cursor: null,
            },
          ],
          pageParams: [undefined],
        },
      ],
    ],
  },
  play: async ({ canvas }) => {
    const act = within(canvas.getByRole("list", { name: "History" })).getByRole("listitem");
    await expect(act).toHaveTextContent(/changed Sentinel amount by import\s*parties\.csv/);
  },
};

/** One attribute's values from its clock: newest first, Current, and Use this value on an older one. */
export const OneAttribute: Story = {
  name: "One attribute",
  args: { onUse: fn() } as never,
  render: function Render(args) {
    const [open, setOpen] = useState(true);
    return (
      <div className="group">
        <AttributeHistory
          recordId={args.recordId}
          slug="vendor"
          name="Sentinel vendor"
          projectSlug="purchasing"
          onUse={(args as unknown as { onUse: (v: unknown) => void }).onUse}
          open={open}
          onOpenChange={setOpen}
          returnTo={() => document.getElementById("vendor-value")}
        />
        <button id="vendor-value" type="button">
          Sentinel vendor value
        </button>
      </div>
    );
  },
  play: async ({ args, canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body);
    const popover = within(await body.findByRole("dialog", { name: "History of Sentinel vendor" }));
    // The popup fades in, so its text is visible once its animation ends.
    await waitFor(() => expect(popover.getByText("Current")).toBeVisible());
    await expect(
      popover.getByRole("link", { name: "Sentinel vendor as of 1 September 2026, 09:00:00 UTC" }),
    ).toBeVisible();
    await userEvent.click(popover.getByRole("button", { name: "Use this value" }));
    await expect((args as unknown as { onUse: ReturnType<typeof fn> }).onUse).toHaveBeenCalledWith(
      "Vendor before",
    );
  },
};
